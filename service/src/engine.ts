import fs from "node:fs/promises";
import path from "node:path";
import { Comfy, ComfyJobError, type OutputFile } from "./comfy.js";
import type { Config } from "./config.js";
import { ModelHashes } from "./hashes.js";
import type { ModelUse } from "./library.js";
import { safeJoin } from "./names.js";
import { mainModel, runOutputs, UsageLog } from "./usage.js";
import { type Graph, modelFiles } from "./workflows.js";

export type ModelGroup = "image" | "sound" | "music" | "turn" | "animate" | "model";
/** The sprite families fill most of the card and the memory, so they never share either. */
const BIG: ModelGroup[] = ["turn", "animate"];

/** Shared GPU-side plumbing for all job runners. */
export class Engine {
  private loadedGroup?: ModelGroup;
  private imageModelOut = false;
  /** Model files the last run used; a run needing any other file loads it first. */
  private onCard = new Set<string>();
  /** The last good run, kept in ComfyUI's history while its models stay on the card. */
  private marker?: string;
  readonly usage: UsageLog;
  private licences?: Record<string, { licence: string; source?: string }>;
  readonly hashes: ModelHashes;

  constructor(readonly comfy: Comfy, readonly config: Config, private comfyOutputDir: string) {
    this.hashes = new ModelHashes(config.modelsDir, path.join(config.dataDir, "cache", "model-hashes.json"));
    this.usage = new UsageLog(path.join(config.dataDir, "usage.jsonl"));
  }

  /** The model family ready on the card now, if known. */
  get currentGroup(): ModelGroup | undefined {
    return this.imageModelOut ? undefined : this.loadedGroup;
  }

  /** Background removal has pushed the image model off the card. */
  imageModelDisplaced(): void {
    this.imageModelOut = true;
  }

  /** After a service restart, picks up the last run's models; run() checks ComfyUI still has them. */
  async resume(): Promise<void> {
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
    this.loadedGroup = group;
    this.imageModelOut = false;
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
    await this.comfy.free();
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

  async models(graph: Graph): Promise<ModelUse[]> {
    this.licences ??= JSON.parse(await fs.readFile(path.join(this.config.configDir, "models.json"), "utf8"));
    const out: ModelUse[] = [];
    for (const rel of modelFiles(graph)) {
      const lic = this.licences![rel];
      out.push({ file: rel, sha256: await this.hashes.get(rel), licence: lic?.licence ?? "unknown", source: lic?.source });
    }
    return out;
  }

  async comfyVersions(): Promise<{ version?: string; pytorch?: string }> {
    const s = await this.comfy.stats().catch(() => undefined);
    return { version: s?.system.comfyui_version, pytorch: s?.system.pytorch_version };
  }

  async houseStyle(): Promise<{ base: string; figures: string; maps: string }> {
    const read = (f: string) => fs.readFile(path.join(this.config.configDir, f), "utf8").then((t) => t.trim());
    return { base: await read("house-style.txt"), figures: await read("house-style-figures.txt"), maps: await read("house-style-maps.txt") };
  }
}
