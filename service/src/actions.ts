import fs from "node:fs/promises";
import path from "node:path";
import { currentClient, currentSource, currentUser, type Source } from "./client.js";
import type { Comfy, DirectRun } from "./comfy.js";
import { log } from "./log.js";

export type ActionState = "queued" | "running" | "processing" | "done" | "failed" | "cancelled";

/** One thing somebody did. Jobs are not stored here: they keep their own files and are merged in when listed. */
export interface Action {
  at: string;
  finishedAt?: string;
  /** "direct": sent straight to ComfyUI, past the service. Missing: older than this record. */
  source?: Source | "direct";
  client?: string;
  /** The person whose token was used; missing for the main token. */
  user?: string;
  action: string;
  target?: string;
  detail?: string;
  state: ActionState;
  error?: string;
  /** ComfyUI's id of a direct run. */
  promptId?: string;
}

const REFRESH_MS = 1500;
/** ComfyUI answers slowly while it loads a model; a list shows what is known by then, and the next one catches up. */
const WAIT_MS = 1000;

/** Remembers actions that aren't jobs, and runs other programs send straight to ComfyUI. */
export class ActionLog {
  private entries?: Promise<Action[]>;
  private writing: Promise<unknown> = Promise.resolve();
  private active: Action[] = [];
  private checked = 0;
  private checking?: Promise<void>;
  private timer?: NodeJS.Timeout;

  constructor(private file: string, private comfy: Comfy) {}

  /** Checks ComfyUI now and then even when nobody looks: its history is lost when it restarts. */
  start(everyMs = 60_000): void {
    void this.checkDirect();
    this.timer = setInterval(() => void this.checkDirect(), everyMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    await this.checking;
    await this.writing;
  }

  private load(): Promise<Action[]> {
    this.entries ??= fs.readFile(this.file, "utf8").catch(() => "").then((t) => t.split("\n").flatMap((line) => {
      try { return [JSON.parse(line) as Action]; } catch { return []; }
    }));
    return this.entries;
  }

  private async add(entry: Action): Promise<void> {
    (await this.load()).push(entry);
    const write = async () => {
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      await fs.appendFile(this.file, JSON.stringify(entry) + "\n");
    };
    // A full disk must not undo the action itself.
    this.writing = this.writing.then(write).catch((e) => log("actions.error", { error: String(e) }));
    await this.writing;
  }

  /** Runs `fn` and records it, with its error if it fails. */
  async record<T>(action: string, target: string | undefined, fn: () => Promise<T>, detail?: string): Promise<T> {
    const started = { at: new Date().toISOString(), source: currentSource(), client: currentClient(), user: currentUser(), action, target, detail };
    const end = (state: ActionState, error?: string) => this.add({ ...started, finishedAt: new Date().toISOString(), state, error });
    let result: T;
    try {
      result = await fn();
    } catch (e) {
      await end("failed", e instanceof Error ? e.message : String(e));
      throw e;
    }
    await end("done");
    return result;
  }

  private checkDirect(): Promise<void> {
    this.checking ??= this.readDirect().catch(() => { this.active = []; }).finally(() => { this.checked = Date.now(); this.checking = undefined; });
    return this.checking;
  }

  private async refresh(): Promise<void> {
    if (Date.now() - this.checked <= REFRESH_MS) return;
    await Promise.race([this.checkDirect(), new Promise((r) => setTimeout(r, WAIT_MS))]);
  }

  private async readDirect(): Promise<void> {
    const runs = await this.comfy.directRuns();
    const known = new Set((await this.load()).map((e) => e.promptId));
    this.active = runs.filter((r) => !r.finishedAt).map(toAction);
    for (const r of runs) if (r.finishedAt && !known.has(r.promptId)) await this.add(toAction(r));
  }

  /** Everything recorded, plus direct runs waiting or running now. */
  async all(): Promise<Action[]> {
    await this.refresh();
    return [...(await this.load()), ...this.active];
  }

  /** Direct runs that hold the card or wait for it now. */
  async directNow(): Promise<number> {
    await this.refresh();
    return this.active.length;
  }
}

function toAction(r: DirectRun): Action {
  return {
    at: r.at, finishedAt: r.finishedAt, source: "direct", client: "this computer", action: "ComfyUI run",
    target: r.name, detail: r.model, state: r.state, error: r.error, promptId: r.promptId,
  };
}
