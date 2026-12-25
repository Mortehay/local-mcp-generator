/** Minimal client for ComfyUI's HTTP API (127.0.0.1 only). */

import { mainModel } from "./usage.js";
import { type Graph, modelFiles } from "./workflows.js";

/** The service's own runs carry this in front of their job id, which tells them from runs sent by anything else. */
const OWN = "forge-";

export class ComfyUnavailable extends Error {
  constructor(url: string) {
    super(`ComfyUI is not running at ${url}. Start it on the asset computer with \`make comfy-up\`, then try again.`);
  }
}

export class ComfyJobError extends Error {
  constructor(message: string, readonly outOfMemory: boolean) {
    super(message);
  }
}

export interface OutputFile { filename: string; subfolder: string; type: string }

/** A run that something other than this service sent to ComfyUI. */
export interface DirectRun {
  promptId: string;
  at: string;
  finishedAt?: string;
  state: "queued" | "running" | "done" | "failed" | "cancelled";
  /** What its files are called, or ComfyUI's id when it saves none. */
  name: string;
  model: string;
  error?: string;
}

/** ComfyUI's queue entry: number, id, graph, extra data. */
type Entry = [number, string, Graph, { client_id?: string; create_time?: number }?, ...unknown[]];

export interface SystemStats {
  system: { comfyui_version?: string; pytorch_version?: string; python_version?: string; ram_total?: number; ram_free?: number };
  devices: { name: string; vram_total: number; vram_free: number }[];
}

const OOM_RE = /out of memory|OutOfMemory|CUDA error: out of memory|allocat/i;

export class Comfy {
  constructor(readonly url: string) {}

  private async request(path: string, init?: RequestInit & { timeoutMs?: number }): Promise<Response> {
    let res: Response;
    try {
      res = await fetch(this.url + path, { ...init, signal: AbortSignal.timeout(init?.timeoutMs ?? 30_000) });
    } catch {
      throw new ComfyUnavailable(this.url);
    }
    return res;
  }

  private async json<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await this.request(path, init);
    const text = await res.text();
    if (!res.ok) throw new ComfyJobError(`ComfyUI answered ${res.status} on ${path}: ${text.slice(0, 1500)}`, false);
    return JSON.parse(text) as T;
  }

  stats(): Promise<SystemStats> {
    return this.json("/system_stats", { timeoutMs: 5000 } as RequestInit);
  }

  /** Waiting, running and recently finished runs that this service didn't send. */
  async directRuns(): Promise<DirectRun[]> {
    // The queue first: a run that ends in between then shows up in both, never in neither.
    const q = await this.json<{ queue_running: Entry[]; queue_pending: Entry[] }>("/queue");
    const history = await this.json<Record<string, { prompt: Entry; status?: { status_str?: string; messages?: [string, any][] } }>>("/history?max_items=100");
    const describe = ([, promptId, graph, extra]: Entry) => {
      const prefix = Object.values(graph).map((n) => n.inputs.filename_prefix).find((v) => typeof v === "string");
      return { promptId, name: String(prefix ?? promptId.slice(0, 8)), model: mainModel(modelFiles(graph)), at: iso(extra?.create_time ?? Date.now()) };
    };
    const direct = (e: Entry) => !String(e[3]?.client_id ?? "").startsWith(OWN);
    const runs = new Map<string, DirectRun>();
    for (const e of q.queue_pending.filter(direct)) runs.set(e[1], { ...describe(e), state: "queued" });
    for (const e of q.queue_running.filter(direct)) runs.set(e[1], { ...describe(e), state: "running" });
    for (const { prompt, status } of Object.values(history).filter((x) => direct(x.prompt))) {
      const messages = status?.messages ?? [];
      const failure = messages.find(([m]) => m === "execution_error")?.[1];
      const base = describe(prompt);
      runs.set(base.promptId, {
        ...base,
        finishedAt: iso(messages.at(-1)?.[1]?.timestamp ?? Date.parse(base.at)),
        state: messages.some(([m]) => m === "execution_interrupted") ? "cancelled" : status?.status_str === "error" ? "failed" : "done",
        error: failure ? `${failure.node_type ?? "node"}: ${failure.exception_message ?? "ComfyUI reported an error"}`.trim() : undefined,
      });
    }
    return [...runs.values()];
  }

  async queue(prompt: Record<string, unknown>, clientId: string): Promise<string> {
    const r = await this.json<{ prompt_id: string }>("/prompt", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt, client_id: clientId }),
    });
    return r.prompt_id;
  }

  /** Waits for a queued prompt; returns its output files or throws ComfyJobError. */
  async wait(promptId: string, signal: AbortSignal, pollMs = 500): Promise<OutputFile[]> {
    for (;;) {
      if (signal.aborted) throw signal.reason ?? new Error("aborted");
      const h = await this.json<Record<string, any>>(`/history/${encodeURIComponent(promptId)}`);
      const entry = h[promptId];
      const status = entry?.status;
      if (status?.status_str === "error") {
        const err = (status.messages ?? []).find((m: any[]) => m[0] === "execution_error")?.[1] ?? {};
        const msg = `${err.node_type ?? "node"}: ${err.exception_message ?? "ComfyUI reported an error"}`.trim();
        throw new ComfyJobError(msg, OOM_RE.test(String(err.exception_type ?? "") + msg));
      }
      if (status?.completed) {
        const files: OutputFile[] = [];
        for (const out of Object.values<any>(entry.outputs ?? {})) {
          for (const f of [...(out.images ?? []), ...(out.audio ?? []), ...(out["3d"] ?? [])]) {
            if (f.type === "output") files.push({ filename: f.filename, subfolder: f.subfolder, type: f.type });
          }
        }
        return files;
      }
      await new Promise((r) => setTimeout(r, pollMs));
    }
  }

  async view(file: OutputFile): Promise<Buffer> {
    const q = new URLSearchParams({ filename: file.filename, subfolder: file.subfolder, type: file.type });
    const res = await this.request(`/view?${q}`, { timeoutMs: 120_000 } as RequestInit);
    if (!res.ok) throw new ComfyJobError(`ComfyUI could not return ${file.filename} (${res.status})`, false);
    return Buffer.from(await res.arrayBuffer());
  }

  async upload(name: string, data: Buffer): Promise<string> {
    const form = new FormData();
    form.append("image", new Blob([new Uint8Array(data)]), name);
    form.append("overwrite", "true");
    const r = await this.json<{ name: string }>("/upload/image", { method: "POST", body: form });
    return r.name;
  }

  async interrupt(): Promise<void> {
    await this.request("/interrupt", { method: "POST" }).catch(() => undefined);
  }

  async free(): Promise<void> {
    await this.request("/free", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ unload_models: true, free_memory: true }),
    });
  }

  /** Whether ComfyUI's history still holds a prompt; history is lost when ComfyUI restarts. */
  async remembers(promptId: string): Promise<boolean> {
    const h = await this.json<Record<string, unknown>>(`/history/${encodeURIComponent(promptId)}`);
    return promptId in h;
  }

  /** Removes a finished prompt from ComfyUI's history. */
  async forget(promptId: string): Promise<void> {
    await this.request("/history", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ delete: [promptId] }),
    }).catch(() => undefined);
  }
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}
