import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { ComfyJobError, ComfyUnavailable } from "./comfy.js";
import { log } from "./log.js";
import type { AssetType } from "./names.js";

export type JobState = "queued" | "running" | "processing" | "done" | "failed" | "cancelled";
const FINAL: JobState[] = ["done", "failed", "cancelled"];

export interface Job {
  id: string;
  type: AssetType;
  state: JobState;
  request: Record<string, unknown>;
  progress: { done: number; total: number; step: string };
  versions: string[];
  error?: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
}

/** What a runner gets to report progress, record versions and notice cancellation. */
export interface JobContext {
  job: Job;
  signal: AbortSignal;
  setState(state: "running" | "processing", step: string): Promise<void>;
  progress(done: number, step: string): Promise<void>;
  addVersion(label: string): Promise<void>;
}

export type Runner = (ctx: JobContext) => Promise<void>;

export class Cancelled extends Error {
  constructor() { super("cancelled"); }
}
class TimedOut extends Error {}
class Stopping extends Error {}
const RESTARTED = "The service restarted while this job was running. Versions listed here were finished before that; submit the job again for the rest.";

/** A disk-backed FIFO queue that runs one job at a time. */
export class JobQueue {
  private jobs = new Map<string, Job>();
  private order: string[] = [];
  private current?: { id: string; abort: AbortController };
  private wake?: () => void;
  private stopped = false;
  private loop?: Promise<void>;

  constructor(
    private dir: string,
    private runners: Partial<Record<AssetType, Runner>>,
    private timeoutMs: number,
    private onInterrupt: () => Promise<void>,
  ) {}

  /** Loads stored jobs: queued ones continue, ones that were running are marked failed. */
  async start(): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
    const files = (await fs.readdir(this.dir)).filter((f) => f.endsWith(".json"));
    const loaded: Job[] = [];
    for (const f of files) {
      try { loaded.push(JSON.parse(await fs.readFile(path.join(this.dir, f), "utf8"))); } catch { /* skip a torn file */ }
    }
    loaded.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const job of loaded) {
      if (job.state === "running" || job.state === "processing") {
        job.state = "failed";
        job.error = RESTARTED;
        job.finishedAt = new Date().toISOString();
        await this.save(job);
      }
      this.jobs.set(job.id, job);
      if (job.state === "queued") this.order.push(job.id);
    }
    this.loop = this.run();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.current) {
      this.current.abort.abort(new Stopping());
      await this.onInterrupt();
    }
    this.wake?.();
    await this.loop;
  }

  async submit(type: AssetType, request: Record<string, unknown>, total: number): Promise<Job> {
    const job: Job = {
      id: randomUUID(), type, state: "queued", request,
      progress: { done: 0, total, step: "waiting in the queue" }, versions: [],
      createdAt: new Date().toISOString(),
    };
    this.jobs.set(job.id, job);
    await this.save(job);
    this.order.push(job.id);
    this.wake?.();
    return job;
  }

  get(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  list(state?: JobState, limit = 20): Job[] {
    return [...this.jobs.values()]
      .filter((j) => !state || j.state === state)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  queueLength(): number {
    return this.order.length;
  }

  running(): Job | undefined {
    return this.current ? this.jobs.get(this.current.id) : undefined;
  }

  async cancel(id: string): Promise<Job | undefined> {
    const job = this.jobs.get(id);
    if (!job || FINAL.includes(job.state)) return job;
    if (job.state === "queued") {
      this.order = this.order.filter((x) => x !== id);
      await this.finish(job, "cancelled");
    } else if (this.current?.id === id) {
      this.current.abort.abort(new Cancelled());
      await this.onInterrupt();
      await this.idle(id);
    }
    return job;
  }

  private async idle(id: string): Promise<void> {
    for (let i = 0; i < 600 && this.current?.id === id; i++) await new Promise((r) => setTimeout(r, 100));
  }

  private async run(): Promise<void> {
    while (!this.stopped) {
      const id = this.order.shift();
      if (!id) {
        await new Promise<void>((r) => { this.wake = r; });
        this.wake = undefined;
        continue;
      }
      const job = this.jobs.get(id);
      if (!job || job.state !== "queued") continue;
      await this.execute(job);
    }
  }

  private async execute(job: Job): Promise<void> {
    const abort = new AbortController();
    this.current = { id: job.id, abort };
    const timer = setTimeout(() => {
      abort.abort(new TimedOut());
      void this.onInterrupt();
    }, this.timeoutMs);
    job.state = "running";
    job.startedAt = new Date().toISOString();
    job.progress.step = "starting";
    await this.save(job);
    log("job.start", { id: job.id, type: job.type });
    const ctx: JobContext = {
      job, signal: abort.signal,
      setState: async (state, step) => { job.state = state; job.progress.step = step; await this.save(job); },
      progress: async (done, step) => { job.progress.done = done; job.progress.step = step; await this.save(job); },
      addVersion: async (label) => { job.versions.push(label); await this.save(job); },
    };
    try {
      const runner = this.runners[job.type];
      if (!runner) throw new Error(`Jobs of type ${job.type} are not available yet.`);
      await runner(ctx);
      await this.finish(job, "done");
    } catch (e) {
      const reason = abort.signal.aborted ? abort.signal.reason : e;
      if (reason instanceof Cancelled) await this.finish(job, "cancelled");
      else if (reason instanceof Stopping) await this.finish(job, "failed", RESTARTED);
      else if (reason instanceof TimedOut) await this.finish(job, "failed", `The job took longer than ${Math.round(this.timeoutMs / 60000)} minutes and was stopped. Try fewer or smaller results, or raise JOB_TIMEOUT_MINUTES.`);
      else await this.finish(job, "failed", explain(e));
    } finally {
      clearTimeout(timer);
      this.current = undefined;
    }
  }

  private async finish(job: Job, state: JobState, error?: string): Promise<void> {
    job.state = state;
    job.finishedAt = new Date().toISOString();
    if (state === "done") job.progress.step = "done";
    if (error) job.error = error;
    await this.save(job);
    log("job.end", { id: job.id, state, error });
  }

  private async save(job: Job): Promise<void> {
    const file = path.join(this.dir, `${job.id}.json`);
    await fs.writeFile(file + ".tmp", JSON.stringify(job, null, 2));
    await fs.rename(file + ".tmp", file);
  }
}

function explain(e: unknown): string {
  if (e instanceof ComfyUnavailable || e instanceof ComfyJobError) return e.message;
  return e instanceof Error ? e.message : String(e);
}
