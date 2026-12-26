import { log } from "./log.js";
import type { UsageLog } from "./usage.js";

/** The two text models in config/llm-models.ini, by their preset names. */
export const TEXT_MODELS = {
  writer: { name: "Qwen3-VL 8B", file: "Qwen3VL-8B-Instruct-Q4_K_M.gguf" },
  lore: { name: "Qwen3.6 35B-A3B", file: "Qwen3.6-35B-A3B-UD-IQ4_XS.gguf" },
} as const;
export type TextModel = keyof typeof TEXT_MODELS;

export class LlmUnavailable extends Error {}

export interface ChatMessage { role: "system" | "user" | "assistant"; content: string }

export interface ChatOptions {
  temperature?: number;
  seed?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  jobId?: string;
  /** How long to wait for another request to finish before giving up. */
  waitMs?: number;
  /** A JSON schema the answer must follow. */
  schema?: Record<string, unknown>;
}

/** A llama.cpp router that loads one text model at a time; requests run one after another. */
export class Llm {
  private busy: Promise<unknown> = Promise.resolve();
  private holder?: string;

  constructor(readonly url: string, private usage: UsageLog) {}

  /** Preset names and whether each is loaded now; undefined when the server can't be reached. */
  async models(): Promise<{ id: string; loaded: boolean }[] | undefined> {
    try {
      const res = await fetch(`${this.url}/models`, { signal: AbortSignal.timeout(3000) });
      if (!res.ok) return undefined;
      const body = (await res.json()) as { data?: { id: string; status?: { value?: string } }[] };
      return (body.data ?? []).map((m) => ({ id: m.id, loaded: m.status?.value === "loaded" }));
    } catch {
      return undefined;
    }
  }

  /** Unloads the text models; the sprite models need their memory. */
  async unload(): Promise<void> {
    for (const m of (await this.models())?.filter((x) => x.loaded) ?? []) {
      await fetch(`${this.url}/models/unload`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: m.id }), signal: AbortSignal.timeout(10_000),
      }).catch(() => undefined);
    }
  }

  async chat(model: TextModel, messages: ChatMessage[], o: ChatOptions = {}): Promise<string> {
    const previous = this.busy;
    let release!: () => void;
    const mine = new Promise<void>((r) => { release = r; });
    // A caller that gives up waiting must not let the next one start before the earlier request ends.
    this.busy = Promise.all([previous.catch(() => undefined), mine]);
    try {
      await waitFor(previous, o.waitMs, () => new LlmUnavailable(
        `The text model is busy${this.holder ? ` with ${this.holder}` : ""}. Try again in a few minutes.`,
      ));
      this.holder = o.jobId ? `job ${o.jobId}` : "another request";
      return await this.send(model, messages, o);
    } finally {
      this.holder = undefined;
      release();
    }
  }

  private async send(model: TextModel, messages: ChatMessage[], o: ChatOptions): Promise<string> {
    const loaded = await this.models();
    if (!loaded) throw new LlmUnavailable(`The text model server is not running at ${this.url}. Start it with make forge-up.`);
    const cold = !loaded.find((m) => m.id === model)?.loaded;
    const at = new Date();
    const logRun = (ok: boolean, tokensIn?: number, tokensOut?: number) => this.usage.add({
      at: at.toISOString(), jobId: o.jobId ?? "", model: TEXT_MODELS[model].name, files: [`llm/${TEXT_MODELS[model].file}`],
      seconds: Math.round((Date.now() - at.getTime()) / 100) / 10, cold, ok, device: "processor", tokensIn, tokensOut,
    });
    let res: Response;
    try {
      res = await fetch(`${this.url}/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: o.signal,
        body: JSON.stringify({
          model, messages, stream: false,
          temperature: o.temperature ?? 0.8, seed: o.seed, max_tokens: o.maxTokens ?? 400,
          chat_template_kwargs: { enable_thinking: false },
          ...(o.schema ? { response_format: { type: "json_schema", json_schema: { name: "answer", schema: o.schema } } } : {}),
        }),
      });
    } catch (e) {
      await logRun(false);
      if (o.signal?.aborted) throw e;
      throw new LlmUnavailable(`The text model server stopped answering: ${e instanceof Error ? e.message : String(e)}`);
    }
    const text = await res.text();
    if (!res.ok) {
      await logRun(false);
      log("llm.error", { model, status: res.status, body: text.slice(0, 500) });
      throw new LlmUnavailable(`The text model answered ${res.status}: ${text.slice(0, 300)}`);
    }
    const body = JSON.parse(text) as { choices?: { message?: { content?: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
    await logRun(true, body.usage?.prompt_tokens, body.usage?.completion_tokens);
    return stripThinking(body.choices?.[0]?.message?.content ?? "");
  }
}

function stripThinking(s: string): string {
  return s.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
}

async function waitFor(p: Promise<unknown>, ms: number | undefined, error: () => Error): Promise<void> {
  if (ms === undefined) { await p.catch(() => undefined); return; }
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(error()), ms); });
  try {
    await Promise.race([p.catch(() => undefined), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
