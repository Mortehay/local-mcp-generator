import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { DBOS, Error as DBOSErrors } from "@dbos-inc/dbos-sdk";
import { ComfyJobError, ComfyUnavailable } from "./comfy.js";
import { currentUser, type Source } from "./client.js";
import { log } from "./log.js";
import type { AssetType } from "./names.js";

/** Lore jobs use the text model only; sprite jobs add to a sprite set; vision jobs lend the card to the vision service; concept jobs draw a concept's preview; show jobs need the processor only; the others make library assets. */
export type JobType = Exclude<AssetType, "mix"> | "lore" | "sprite" | "vision" | "concept";

export type JobState = "queued" | "running" | "processing" | "done" | "failed" | "cancelled";
const FINAL: JobState[] = ["done", "failed", "cancelled"];

export interface Job {
  id: string;
  type: JobType;
  state: JobState;
  request: Record<string, unknown>;
  progress: { done: number; total: number; step: string };
  versions: string[];
  /** What a job made that isn't a library version, such as a lore entry. */
  result?: Record<string, unknown>;
  error?: string;
  /** The address that asked for the job; jobs are shared fairly between addresses. */
  client?: string;
  /** The person whose token asked for it; missing for the main token. */
  user?: string;
  /** How it was asked for; missing on jobs from before this was recorded. */
  source?: Source;
  /** The caller's own id for the request, and a hash of what was asked, to recognise the same request sent again. */
  clientRef?: string;
  refHash?: string;
  /** Lower runs sooner: how many unfinished jobs this client already had when it asked. */
  priority?: number;
  cancelRequested?: boolean;
  timeoutMs?: number;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
}

/** What a runner gets: checkpointed steps, progress reporting, and a folder for files between steps. */
export interface JobContext {
  job: Job;
  /** Empty folder for this job's in-between files; removed when the job ends. */
  workDir: string;
  /** Runs `fn` once: after a restart a finished step returns its saved result instead of running again. */
  step<T>(name: string, fn: (signal: AbortSignal) => Promise<T>): Promise<T>;
  setState(state: "running" | "processing", step: string): Promise<void>;
  progress(done: number, step: string): Promise<void>;
  addVersion(label: string): Promise<void>;
  setResult(result: Record<string, unknown>): Promise<void>;
}

export type Runner = (ctx: JobContext) => Promise<void>;

export type JobRef = Required<Pick<Job, "clientRef" | "refHash">>;

/** A caller's id used again for a request that asks for something else. */
export class RefReused extends Error {}

export interface QueueOptions {
  dir: string;
  workDir: string;
  databaseUrl: string;
  runners: Partial<Record<JobType, Runner>>;
  timeoutMs: number;
  onInterrupt: () => Promise<void>;
  /** Runs on each finished version before the job lists it. Must not throw. */
  onVersion?: (type: JobType, label: string) => Promise<void>;
  pollMs?: number;
}

/** Shows don't touch the card, so they have a line of their own and never wait for it. */
export type Lane = "card" | "processor";
export const laneOf = (type: JobType): Lane => (type === "show" ? "processor" : "card");
const LANES: Record<Lane, string> = { card: "forge-jobs", processor: "forge-processor" };
// Fixed, so jobs that were running before an update are resumed by the updated service.
const APP_VERSION = "forge-jobs-1";
const LOST = "The job queue lost track of this job (its database was reset). Versions listed here were finished; submit the job again for the rest.";

// DBOS runs one registered workflow per process; it calls into whichever queue is started.
let active: JobQueue | undefined;
const never = () => new Promise<never>(() => {});

/** A Postgres-backed queue (DBOS) that runs one job at a time in each lane, fairly between clients, and resumes after restarts. */
export class JobQueue {
  private jobs = new Map<string, Job>();
  private stopping = new AbortController();
  private current: Partial<Record<Lane, string>> = {};
  private workflow?: (id: string) => Promise<void>;

  constructor(private o: QueueOptions) {}

  async start(): Promise<void> {
    if (active) throw new Error("Only one job queue can run in a process.");
    await fs.mkdir(this.o.dir, { recursive: true });
    for (const f of (await fs.readdir(this.o.dir)).filter((x) => x.endsWith(".json"))) {
      try {
        const job: Job = JSON.parse(await fs.readFile(path.join(this.o.dir, f), "utf8"));
        this.jobs.set(job.id, job);
      } catch { /* skip a torn file */ }
    }
    active = this;
    DBOS.setConfig({ name: "forge-assets", systemDatabaseUrl: this.o.databaseUrl, applicationVersion: APP_VERSION, executorID: "forge", logLevel: "warn" });
    this.workflow = DBOS.registerWorkflow(async (id: string) => active?.execute(id), { name: "forge-job" });
    try {
      await DBOS.launch();
      for (const queue of Object.values(LANES)) await DBOS.registerQueue(queue, { globalConcurrency: 1, workerConcurrency: 1, minPollingIntervalMs: this.o.pollMs ?? 500, onConflict: "always_update" });
      await this.reconcile();
    } catch (e) {
      active = undefined;
      await DBOS.shutdown({ deregister: true }).catch(() => {});
      throw new Error(`The job queue's database can't be reached: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Brings job files in line with the queue database, for jobs that ended or vanished while the service was off. */
  private async reconcile(): Promise<void> {
    for (const job of this.jobs.values()) {
      if (FINAL.includes(job.state)) continue;
      const s = await DBOS.getWorkflowStatus(job.id);
      if (!s) await this.finish(job, "failed", LOST);
      else if (s.status === "CANCELLED") await this.finish(job, job.cancelRequested ? "cancelled" : "failed", job.cancelRequested ? undefined : timedOut(job, this.o.timeoutMs));
      else if (s.status === "SUCCESS" || s.status === "ERROR") await this.finish(job, "failed", job.error ?? LOST);
      else if (job.state !== "queued") job.progress.step = "resuming after a restart";
    }
  }

  /** Stops taking jobs. A running job is interrupted and left for the next start to resume. */
  async stop(): Promise<void> {
    this.stopping.abort();
    if (this.current.card) await this.o.onInterrupt();
    await DBOS.shutdown({ deregister: true });
    if (active === this) active = undefined;
  }

  async submit(type: JobType, request: Record<string, unknown>, total: number, client = "local", source?: Source, timeoutMs = this.o.timeoutMs, ref?: JobRef): Promise<Job> {
    // Nothing is awaited before the job is in the list, so two equal requests at once make one job.
    const existing = ref && this.byRef(ref, client);
    if (existing) return existing;
    const priority = [...this.jobs.values()].filter((j) => j.client === client && laneOf(j.type) === laneOf(type) && !FINAL.includes(j.state)).length;
    const job: Job = {
      id: randomUUID(), type, timeoutMs, state: "queued", request, client, user: currentUser(), source, ...ref, priority,
      progress: { done: 0, total, step: "waiting in the queue" }, versions: [],
      createdAt: new Date().toISOString(),
    };
    this.jobs.set(job.id, job);
    await this.save(job);
    await DBOS.startWorkflow(this.workflow!, { workflowID: job.id, queueName: LANES[laneOf(type)], timeoutMS: timeoutMs, enqueueOptions: { priority } })(job.id);
    return job;
  }

  get(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  /** The job this caller already made with its id. A caller is a token's holder, or the address when the main token is used. */
  byRef(ref: JobRef, client: string): Job | undefined {
    const user = currentUser();
    const job = [...this.jobs.values()].find((j) => j.clientRef === ref.clientRef && (user ? j.user === user : !j.user && j.client === client));
    if (job && job.refHash !== ref.refHash) throw new RefReused(`clientRef "${ref.clientRef}" already belongs to job ${job.id}, which asked for something else. Use a new one.`);
    return job;
  }

  list(state?: JobState, limit = 20): Job[] {
    return [...this.jobs.values()]
      .filter((j) => !state || j.state === state)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  /** A lane's waiting jobs in the order the queue starts them: lower priority first, then oldest first. */
  waiting(lane: Lane = "card"): Job[] {
    return [...this.jobs.values()]
      .filter((j) => j.state === "queued" && laneOf(j.type) === lane)
      .sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0) || a.createdAt.localeCompare(b.createdAt));
  }

  queueLength(): number {
    return this.waiting().length;
  }

  running(lane: Lane = "card"): Job | undefined {
    const id = this.current[lane];
    return id ? this.jobs.get(id) : undefined;
  }

  async cancel(id: string): Promise<Job | undefined> {
    const job = this.jobs.get(id);
    if (!job || FINAL.includes(job.state)) return job;
    job.cancelRequested = true;
    await this.save(job);
    await DBOS.cancelWorkflow(id);
    const lane = laneOf(job.type);
    if (this.current[lane] === id) {
      if (lane === "card") await this.o.onInterrupt();
      for (let i = 0; i < 600 && this.current[lane] === id; i++) await new Promise((r) => setTimeout(r, 100));
    } else if (job.state === "queued") {
      await this.finish(job, "cancelled");
    }
    return job;
  }

  /** The workflow body. Throws only when the service is stopping, which leaves the job for the next start. */
  private async execute(id: string): Promise<void> {
    const job = this.jobs.get(id);
    if (!job || FINAL.includes(job.state)) return;
    const lane = laneOf(job.type);
    this.current[lane] = id;
    const resumed = job.state !== "queued";
    job.state = "running";
    job.startedAt ??= new Date().toISOString();
    job.progress.step = resumed ? "resuming after a restart" : "starting";
    await this.save(job);
    log("job.start", { id, type: job.type, resumed });

    const workDir = path.join(this.o.workDir, id);
    await fs.mkdir(workDir, { recursive: true });
    let signal: AbortSignal | undefined;
    const ctx: JobContext = {
      job, workDir,
      step: (name, fn) => DBOS.runStep(async () => {
        signal = AbortSignal.any([this.stopping.signal, DBOS.stepStatus?.cancelSignal ?? new AbortController().signal]);
        try {
          return await fn(signal);
        } catch (e) {
          if (this.stopping.signal.aborted) return never();
          throw e;
        }
      }, { name }),
      setState: async (state, step) => { job.state = state; job.progress.step = step; await this.save(job); },
      progress: async (done, step) => { job.progress.done = done; job.progress.step = step; await this.save(job); },
      addVersion: async (label) => {
        await this.o.onVersion?.(job.type, label);
        if (!job.versions.includes(label)) job.versions.push(label);
        await this.save(job);
      },
      setResult: async (result) => { job.result = result; await this.save(job); },
    };
    try {
      const runner = this.o.runners[job.type];
      if (!runner) throw new Error(`Jobs of type ${job.type} are not available yet.`);
      await runner(ctx);
      await this.finish(job, "done");
    } catch (e) {
      if (this.stopping.signal.aborted) return never();
      // A cancel or time limit that lands as a step ends shows up as a conflict: the step can't be recorded.
      const stopped = signal?.aborted || e instanceof DBOSErrors.DBOSWorkflowCancelledError || e instanceof DBOSErrors.DBOSWorkflowConflictError;
      if (stopped && job.cancelRequested) await this.finish(job, "cancelled");
      else if (stopped) await this.finish(job, "failed", timedOut(job, this.o.timeoutMs));
      else await this.finish(job, "failed", explain(e));
    } finally {
      if (!this.stopping.signal.aborted) {
        delete this.current[lane];
        await fs.rm(workDir, { recursive: true, force: true });
      }
    }
  }

  private async finish(job: Job, state: JobState, error?: string): Promise<void> {
    if (FINAL.includes(job.state)) return;
    job.state = state;
    job.finishedAt = new Date().toISOString();
    if (state === "done") job.progress.step = "done";
    if (error) job.error = error;
    await this.save(job);
    log("job.end", { id: job.id, state, error });
  }

  /** Saves of one job run in turn, so a cancel and the runner can't both use its temporary file. */
  private saving = new Map<string, Promise<void>>();

  private save(job: Job): Promise<void> {
    const file = path.join(this.o.dir, `${job.id}.json`);
    const write = async () => {
      await fs.writeFile(file + ".tmp", JSON.stringify(job, null, 2));
      await fs.rename(file + ".tmp", file);
    };
    const next = (this.saving.get(job.id) ?? Promise.resolve()).then(write, write);
    this.saving.set(job.id, next);
    void next.finally(() => { if (this.saving.get(job.id) === next) this.saving.delete(job.id); }).catch(() => undefined);
    return next;
  }
}

function explain(e: unknown): string {
  if (e instanceof ComfyUnavailable || e instanceof ComfyJobError) return e.message;
  return e instanceof Error ? e.message : String(e);
}

function timedOut(job: Job, usual: number): string {
  return `The job took longer than ${Math.round((job.timeoutMs ?? usual) / 60000)} minutes and was stopped. Try fewer or smaller results, or raise JOB_TIMEOUT_MINUTES.`;
}
