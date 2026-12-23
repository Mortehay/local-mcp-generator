import fs from "node:fs/promises";
import path from "node:path";
import { Comfy, ComfyJobError, type OutputFile } from "./comfy.js";
import type { Config } from "./config.js";
import { ModelHashes } from "./hashes.js";
import type { ModelUse } from "./library.js";
import { safeJoin } from "./names.js";
import { type Graph, modelFiles } from "./workflows.js";

export type ModelGroup = "image" | "sound" | "music";

/** Shared GPU-side plumbing for all job runners. */
export class Engine {
  private loadedGroup?: ModelGroup;
  private imageModelOut = false;
  private licences?: Record<string, { licence: string; source?: string }>;
  readonly hashes: ModelHashes;

  constructor(readonly comfy: Comfy, readonly config: Config, private comfyOutputDir: string) {
    this.hashes = new ModelHashes(config.modelsDir, path.join(config.dataDir, "cache", "model-hashes.json"));
  }

  /** The model family ready on the card now, if known. */
  get currentGroup(): ModelGroup | undefined {
    return this.imageModelOut ? undefined : this.loadedGroup;
  }

  /** Background removal has pushed the image model off the card. */
  imageModelDisplaced(): void {
    this.imageModelOut = true;
  }

  /** Unloads models when the next job needs a different family. */
  async useGroup(group: ModelGroup): Promise<void> {
    if (this.loadedGroup && this.loadedGroup !== group) await this.comfy.free();
    this.loadedGroup = group;
    this.imageModelOut = false;
  }

  /** Queues a graph and waits; on out-of-memory frees all models and retries once. */
  async run(graph: Graph, jobId: string, signal: AbortSignal): Promise<{ promptId: string; files: OutputFile[] }> {
    for (let attempt = 1; ; attempt++) {
      const promptId = await this.comfy.queue(graph, `forge-${jobId}`);
      try {
        return { promptId, files: await this.comfy.wait(promptId, signal) };
      } catch (e) {
        if (e instanceof ComfyJobError && e.outOfMemory) {
          await this.comfy.free();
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

  /** Downloads an output and deletes ComfyUI's copy, so files are not stored twice. */
  async take(file: OutputFile, promptId: string): Promise<Buffer> {
    const data = await this.comfy.view(file);
    const local = safeJoin(this.comfyOutputDir, file.subfolder, file.filename);
    await fs.rm(local, { force: true }).catch(() => undefined);
    await fs.rmdir(path.dirname(local)).catch(() => undefined);
    await this.comfy.forget(promptId);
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
