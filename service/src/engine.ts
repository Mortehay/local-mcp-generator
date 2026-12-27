import fs from "node:fs/promises";
import path from "node:path";
import { Comfy, ComfyJobError, type OutputFile } from "./comfy.js";
import type { Concepts } from "./concepts.js";
import type { Config } from "./config.js";
import { ModelHashes } from "./hashes.js";
import type { ModelUse } from "./library.js";
import { safeJoin } from "./names.js";
import { mainModel, runOutputs, UsageLog } from "./usage.js";
import { Tts } from "./tts.js";
import { type Graph, modelFiles } from "./workflows.js";

export type ModelGroup = "image" | "sound" | "music" | "turn" | "animate" | "model" | "speech";
/** The sprite families fill most of the card and the memory, and speech runs outside ComfyUI, so they never share either. */
const BIG: ModelGroup[] = ["turn", "animate", "speech"];
/** Free card memory, in bytes, that speech needs. */
const SPEECH_NEEDS = 7 * 2 ** 30;

/** Shared GPU-side plumbing for all job runners. */
export class Engine {
  private loadedGroup?: ModelGroup;
  /** Model files the last run used; a run needing any other file loads it first. */
  private onCard = new Set<string>();
  /** The last good run, kept in ComfyUI's history while its models stay on the card. */
  private marker?: string;
  readonly usage: UsageLog;
  private licences?: Record<string, { licence: string; source?: string }>;
  readonly hashes: ModelHashes;
  readonly tts: Tts;

  constructor(readonly comfy: Comfy, readonly config: Config, readonly concepts: Concepts, private comfyOutputDir: string) {
    this.hashes = new ModelHashes(config.modelsDir, path.join(config.dataDir, "cache", "model-hashes.json"));
    this.tts = new Tts(config.ttsUrl);
    this.usage = new UsageLog(path.join(config.dataDir, "usage.jsonl"));
  }

  /** The model family ready on the card now, if known. */
  get currentGroup(): ModelGroup | undefined {
    return this.loadedGroup;
  }

  /** After a service restart, picks up the last run's models; run() checks ComfyUI still has them. */
  async resume(): Promise<void> {
    await this.tts.unload();
    const last = (await this.usage.all()).filter((r) => r.device !== "processor").at(-1);
    if (!last?.ok || !last.promptId) return;
    this.onCard = new Set(last.files);
    this.marker = last.promptId;
  }

  /** ComfyUI forgets its history when it restarts, and its models with it. */
  private async checkComfyKept(): Promise<void> {
    if (!this.marker || (await this.comfy.remembers(this.marker).catch(() => false))) return;
    this.onCard.clear();
    this.marker = undefined;
  }

  /** Unloads models when the next job needs a different family. */
  async useGroup(group: ModelGroup): Promise<void> {
    if (this.loadedGroup !== group && (this.loadedGroup || BIG.includes(group))) await this.free();
    if (group === "speech" && this.loadedGroup !== group) await this.waitForCard();
    this.loadedGroup = group;
  }

  /** ComfyUI answers at once when asked to unload, and does it a moment later. */
  private async waitForCard(): Promise<void> {
    for (const end = Date.now() + 30_000; Date.now() < end; await new Promise((r) => setTimeout(r, 250))) {
      if ((await this.comfy.stats()).devices.every((d) => d.vram_free >= SPEECH_NEEDS)) return;
    }
  }

  /** Runs one piece of speech and logs it like any other model run. */
  async speak(jobId: string, file: string, run: () => Promise<Buffer>, length: (wav: Buffer) => Promise<number>): Promise<Buffer> {
    const at = new Date(), cold = (await this.tts.health())?.loaded !== (file.includes("VoiceDesign") ? "design" : "speak");
    const logRun = (ok: boolean, audioSeconds?: number) => this.usage.add({
      at: at.toISOString(), jobId, model: mainModel([file]), files: [file], seconds: Math.round((Date.now() - at.getTime()) / 100) / 10, cold, ok, audioSeconds,
    });
    try {
      const wav = await run();
      await logRun(true, Math.round((await length(wav)) * 10) / 10);
      return wav;
    } catch (e) {
      await logRun(false);
      throw e;
    }
  }

  /** Queues a graph and waits; on out-of-memory frees all models and retries once. */
  async run(graph: Graph, jobId: string, signal: AbortSignal): Promise<{ promptId: string; files: OutputFile[] }> {
    const models = modelFiles(graph);
    await this.checkComfyKept();
    for (let attempt = 1; ; attempt++) {
      const at = new Date();
      const cold = models.some((f) => !this.onCard.has(f));
      const logRun = (ok: boolean, outputs: OutputFile[] = []) => this.usage.add({
        at: at.toISOString(), jobId, promptId, model: mainModel(models), files: models, seconds: Math.round((Date.now() - at.getTime()) / 100) / 10,
        cold, ok, ...(ok ? runOutputs(graph, outputs) : {}),
      });
      const promptId = await this.comfy.queue(graph, `forge-${jobId}`);
      try {
        const outputs = await this.comfy.wait(promptId, signal);
        this.onCard = new Set(models);
        if (this.marker) await this.comfy.forget(this.marker);
        this.marker = promptId;
        await logRun(true, outputs);
        return { promptId, files: outputs };
      } catch (e) {
        await logRun(false);
        if (e instanceof ComfyJobError && e.outOfMemory) {
          await this.free();
          if (attempt === 1) continue;
          throw new ComfyJobError(
            "Ran out of video memory even after unloading all models and retrying. Use a smaller width and height, fewer references, or a shorter length.",
            true,
          );
        }
        throw e;
      } finally {
        if (signal.aborted) await this.comfy.interrupt();
      }
    }
  }

  /** Unloads everything, giving the card and the memory back. */
  async unload(): Promise<void> {
    await this.free();
    this.loadedGroup = undefined;
  }

  private async free(): Promise<void> {
    await Promise.all([this.comfy.free(), this.tts.unload()]);
    this.onCard.clear();
    if (this.marker) await this.comfy.forget(this.marker);
    this.marker = undefined;
  }

  /** Downloads an output and deletes ComfyUI's copy, so files are not stored twice. */
  async take(file: OutputFile, promptId: string): Promise<Buffer> {
    const data = await this.comfy.view(file);
    const local = safeJoin(this.comfyOutputDir, file.subfolder, file.filename);
    await fs.rm(local, { force: true }).catch(() => undefined);
    await fs.rmdir(path.dirname(local)).catch(() => undefined);
    if (promptId !== this.marker) await this.comfy.forget(promptId);
    return data;
  }

  models(graph: Graph): Promise<ModelUse[]> {
    return this.modelUses(modelFiles(graph));
  }

  async modelUses(files: string[]): Promise<ModelUse[]> {
    this.licences ??= JSON.parse(await fs.readFile(path.join(this.config.configDir, "models.json"), "utf8"));
    const out: ModelUse[] = [];
    for (const rel of files) {
      const lic = this.licences![rel];
      out.push({ file: rel, sha256: await this.hashes.get(rel), licence: lic?.licence ?? "unknown", source: lic?.source });
    }
    return out;
  }

  async comfyVersions(): Promise<{ version?: string; pytorch?: string }> {
    const s = await this.comfy.stats().catch(() => undefined);
    return { version: s?.system.comfyui_version, pytorch: s?.system.pytorch_version };
  }
}
