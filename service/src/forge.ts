import { randomInt } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import type { MusicRequest, SoundRequest } from "./audio-jobs.js";
import type { ActionLog, ActionState } from "./actions.js";
import { currentClient, currentSource, type Source } from "./client.js";
import { ComfyUnavailable } from "./comfy.js";
import type { Engine } from "./engine.js";
import { checkAgainSeconds, estimate } from "./estimate.js";
import { type ImageRequest, MAX_SEED } from "./image.js";
import type { ExpandRequest, Imaginer, LoreRequest } from "./imagine.js";
import { TEXT_MODELS, type TextModel } from "./llm.js";
import type { LoreEntryInput } from "./lore.js";
import type { Job, JobQueue, JobState } from "./jobs.js";
import type { MapRequest } from "./map.js";
import type { AssetRecord, AssetStatus, Library } from "./library.js";
import type { AssetType } from "./names.js";
import type { References } from "./references.js";
import { summarize } from "./usage.js";

export class UserError extends Error {}

/** The actions both the MCP tools and the web page use. */
export class Forge {
  constructor(
    readonly engine: Engine,
    readonly queue: JobQueue,
    readonly library: Library,
    readonly refs: References,
    readonly imaginer: Imaginer,
    readonly actions: ActionLog,
  ) {}

  private get publicUrl() { return this.engine.config.publicUrl; }

  fileUrl(name: string, version: string, file: string): string {
    return `${this.publicUrl}/files/${name}/${version}/${file}`;
  }

  async status() {
    const c = this.engine.config;
    let comfy: Record<string, unknown>;
    try {
      const s = await this.engine.comfy.stats();
      comfy = {
        running: true, url: c.comfyUrl, version: s.system.comfyui_version, pytorch: s.system.pytorch_version,
        devices: s.devices.map((d) => ({ name: d.name, vramTotalGiB: gib(d.vram_total), vramFreeGiB: gib(d.vram_free) })),
        ramFreeGiB: s.system.ram_free ? gib(s.system.ram_free) : undefined,
      };
    } catch (e) {
      comfy = { running: false, url: c.comfyUrl, message: e instanceof ComfyUnavailable ? e.message : String(e) };
    }
    const disk = await fs.statfs(c.dataDir).then((s) => ({ freeGiB: gib(s.bavail * s.bsize), totalGiB: gib(s.blocks * s.bsize) }));
    const expected = Object.keys(JSON.parse(await fs.readFile(path.join(c.configDir, "models.json"), "utf8")));
    const models = await Promise.all(expected.map(async (m) => ({ file: m, found: await fs.access(path.join(c.modelsDir, m)).then(() => true, () => false) })));
    const running = this.queue.running();
    const text = await this.imaginer.llm.models();
    const textModels = {
      running: Boolean(text), url: this.imaginer.llm.url,
      models: (Object.keys(TEXT_MODELS) as TextModel[]).map((id) => ({
        id, name: TEXT_MODELS[id].name, file: TEXT_MODELS[id].file,
        use: id === "writer" ? "long prompts (expand_prompt, imagine)" : "lore (lore_imagine)",
        listed: Boolean(text?.some((m) => m.id === id)), loaded: Boolean(text?.find((m) => m.id === id)?.loaded),
      })),
    };
    return {
      comfyui: comfy, textModels, disk, models,
      queue: { waiting: this.queue.queueLength(), running: running ? { id: running.id, type: running.type, step: running.progress.step } : null, direct: await this.actions.directNow() },
      available: ["image", "map", "sound", "music", ...(text ? ["text"] : [])],
    };
  }

  /** Refuses at once if ComfyUI is down, so the caller hears it plainly instead of a failed job later. */
  private async requireComfy(): Promise<void> {
    await this.engine.comfy.stats();
  }

  /** Refuses imagine at once when the text model server is down. */
  private async requireText(req: { imagine?: boolean }): Promise<void> {
    if (req.imagine && !(await this.imaginer.llm.models())) {
      throw new UserError(`imagine needs the text model server, and it isn't running at ${this.imaginer.llm.url}. Start it with make forge-up on the asset computer, or set imagine to false.`);
    }
  }

  async submitImage(req: ImageRequest): Promise<Job> {
    await this.requireComfy();
    await this.requireText(req);
    await this.library.assertNameFree(req.name, "image");
    for (const id of req.references ?? []) await this.refs.load(id);
    const request = { ...req, seed: req.seed ?? randomInt(0, MAX_SEED - 8) };
    return this.queue.submit("image", request, req.count, currentClient(), currentSource());
  }

  async submitMap(req: MapRequest): Promise<Job> {
    await this.requireComfy();
    await this.requireText(req);
    await this.library.assertNameFree(req.name, "map");
    const request = { ...req, seed: req.seed ?? randomInt(0, MAX_SEED - 8) };
    return this.queue.submit("map", request, req.count, currentClient(), currentSource());
  }

  async submitSound(req: SoundRequest): Promise<Job> {
    return this.submitAudio("sound", req);
  }

  async submitMusic(req: MusicRequest): Promise<Job> {
    return this.submitAudio("music", req);
  }

  private async submitAudio(type: "sound" | "music", req: SoundRequest | MusicRequest): Promise<Job> {
    await this.requireComfy();
    await this.requireText(req);
    await this.library.assertNameFree(req.name, type);
    const request = { ...req, seed: req.seed ?? randomInt(0, MAX_SEED - 8) };
    return this.queue.submit(type, request, req.count, currentClient(), currentSource());
  }

  jobView(job: Job) {
    const q = estimate(job, this.queue.running(), this.queue.waiting(), this.engine.currentGroup);
    return {
      id: job.id, type: job.type, state: job.state, error: job.error,
      client: job.client, source: job.source,
      progress: job.progress,
      ...(q ? { queue: q, checkAgainInSeconds: checkAgainSeconds(q.estimatedFinishSeconds) } : {}),
      versions: job.versions.map((v) => {
        const [name, version] = v.split("@") as [string, string];
        return { name, version };
      }),
      ...(job.result ? { result: job.result } : {}),
      request: job.request,
      createdAt: job.createdAt, startedAt: job.startedAt, finishedAt: job.finishedAt,
    };
  }

  getJob(id: string) {
    const job = this.queue.get(id);
    if (!job) throw new UserError(`No job with id ${id}.`);
    return this.jobView(job);
  }

  listJobs(state?: JobState, limit?: number) {
    return this.queue.list(state, limit).map((j) => this.jobView(j));
  }

  /** Jobs that waited or ran in the last `hours`, plus everything not finished, for the queue timeline. */
  async timeline(hours: number) {
    const now = Date.now(), from = now - hours * 3_600_000;
    const active = (j: Job) => !j.finishedAt || Date.parse(j.finishedAt) >= from;
    const jobs = this.queue.list(undefined, Number.MAX_SAFE_INTEGER).filter(active).map((j) => {
      const v = this.jobView(j);
      const r = j.request as { name?: string; kind?: string; count?: number };
      return {
        id: v.id, type: v.type, state: v.state, client: v.client ?? "local", name: r.name, kind: r.kind, count: r.count ?? 1,
        step: v.progress.step, done: v.progress.done, queue: v.queue, error: v.error,
        createdAt: v.createdAt, startedAt: v.startedAt, finishedAt: v.finishedAt, versions: v.versions,
      };
    });
    const direct = (await this.actions.all()).filter((a) => a.source === "direct" && (!a.finishedAt || Date.parse(a.finishedAt) >= from)).map((a) => ({
      id: a.promptId!, type: "direct", state: a.state, client: "ComfyUI direct", name: a.target, kind: a.detail, count: 1,
      step: "running outside the service", done: 0, error: a.error,
      createdAt: a.at, startedAt: a.state === "queued" ? undefined : a.at, finishedAt: a.finishedAt, versions: [],
    }));
    return { now: new Date(now).toISOString(), from: new Date(from).toISOString(), jobs: [...jobs, ...direct] };
  }

  /** What anybody did in the last `hours`, newest first: jobs, other changes, and runs sent straight to ComfyUI. */
  async listActions(hours: number, source?: Source | "direct" | "unknown", limit = 300) {
    const from = Date.now() - hours * 3_600_000;
    const jobs = this.queue.list(undefined, Number.MAX_SAFE_INTEGER).map((j) => {
      const r = j.request as { name?: string; kind?: string; count?: number };
      const v = this.jobView(j);
      return {
        at: j.createdAt, finishedAt: j.finishedAt, source: j.source as Source | "direct" | undefined, client: j.client, action: `generate ${j.type}`,
        target: r.name, detail: [r.kind, (r.count ?? 1) > 1 ? `×${r.count}` : ""].filter(Boolean).join(" "), state: j.state as ActionState,
        error: j.error, jobId: j.id, versions: v.versions, result: v.result,
      };
    });
    const rows = [...jobs, ...(await this.actions.all())]
      .filter((a) => !a.finishedAt || Date.parse(a.finishedAt) >= from)
      .filter((a) => !source || (a.source ?? "unknown") === source)
      .sort((a, b) => b.at.localeCompare(a.at));
    return { total: rows.length, actions: rows.slice(0, limit) };
  }

  /** Usage per model, per client and per day; `days` 0 means everything logged. */
  async usage(days: number, tzOffsetMinutes: number) {
    const since = days > 0 ? Date.now() - days * 86_400_000 : undefined;
    return summarize(await this.engine.usage.all(), this.queue.list(undefined, Number.MAX_SAFE_INTEGER), since, tzOffsetMinutes);
  }

  async cancelJob(id: string) {
    const known = this.queue.get(id);
    if (!known) throw new UserError(`No job with id ${id}.`);
    const job = await this.actions.record("cancel job", known.request.name as string | undefined, () => this.queue.cancel(id), known.type);
    return this.jobView(job!);
  }

  /** Long prompts from a short idea, written now (not queued); waits at most a minute for the text model to be free. */
  async expand(req: ExpandRequest) {
    return this.actions.record("expand prompt", undefined, async () => ({ prompts: await this.imaginer.expand(req, { waitMs: 60_000 }) }), `${req.type}: ${req.prompt.slice(0, 80)}`);
  }

  async listLore() {
    return (await this.imaginer.lore.list()).map(({ text, ...e }) => ({ ...e, words: text.split(/\s+/).filter(Boolean).length }));
  }

  getLore(name: string) {
    return this.imaginer.lore.get(name);
  }

  writeLore(input: LoreEntryInput) {
    return this.actions.record("write lore", input.name, () => this.imaginer.lore.write(input, "owner"), input.kind);
  }

  removeLore(name: string) {
    return this.actions.record("delete lore", name, () => this.imaginer.lore.remove(name));
  }

  /** Queues the lore model writing a new entry. It shares the queue so it never competes with a job for memory. */
  async submitLore(req: LoreRequest): Promise<Job> {
    if (await this.imaginer.lore.exists(req.name)) throw new UserError(`A lore entry named "${req.name}" already exists. Pick another name, or change it with lore_write.`);
    if (!(await this.imaginer.llm.models())) throw new UserError(`The text model server isn't running at ${this.imaginer.llm.url}. Start it with make forge-up on the asset computer.`);
    return this.queue.submit("lore", req, 1, currentClient(), currentSource());
  }

  async listAssets(filter: { type?: AssetType; kind?: string; status?: AssetStatus; search?: string }) {
    const records = await this.library.list(filter);
    const byName = new Map<string, { name: string; type: AssetType; kind: string; versions: { version: string; status: AssetStatus; createdAt: string }[] }>();
    for (const r of records) {
      const e = byName.get(r.name) ?? { name: r.name, type: r.type, kind: r.kind, versions: [] };
      e.versions.push({ version: r.version, status: r.status, createdAt: r.createdAt });
      byName.set(r.name, e);
    }
    return [...byName.values()];
  }

  async getAsset(name: string, version: string): Promise<{ record: AssetRecord; links: Record<string, string>; preview?: Buffer }> {
    const { record, dir } = await this.library.record(name, version);
    const links = Object.fromEntries(record.files.map((f) => [f, this.fileUrl(name, version, f)]));
    let preview: Buffer | undefined;
    if (record.type === "image" || record.type === "map") {
      const src = ["overlay.png", "transparent.png", "original.png"].find((f) => record.files.includes(f))!;
      preview = await sharp(path.join(dir, src)).resize(768, 768, { fit: "inside", withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
    } else if (record.files.includes("waveform.png")) {
      preview = await sharp(path.join(dir, "waveform.png")).webp({ quality: 82 }).toBuffer();
    }
    return { record, links, preview };
  }

  review(name: string, version: string, status: "approved" | "rejected", note?: string) {
    return this.actions.record(status === "approved" ? "approve" : "reject", `${name}@${version}`, () => this.library.review(name, version, status, note), note);
  }

  /** Makes the next version of an image as a left-right flip of an existing one. The source stays as it is. */
  mirror(name: string, version: string): Promise<AssetRecord> {
    return this.actions.record("mirror image", `${name}@${version}`, () => this.makeMirror(name, version));
  }

  private async makeMirror(name: string, version: string): Promise<AssetRecord> {
    const { record, dir: src } = await this.library.record(name, version);
    if (record.type !== "image") throw new UserError(`Only images can be mirrored; "${name}" is a ${record.type}.`);
    const { version: next, dir } = await this.library.newVersion(record.type, name);
    const pictures = ["original.png", "transparent.png"].filter((f) => record.files.includes(f));
    for (const f of pictures) await sharp(path.join(src, f)).flop().png().toFile(path.join(dir, f));
    await sharp(path.join(dir, "original.png")).webp({ quality: 90 }).toFile(path.join(dir, "final.webp"));
    const workflows = record.files.filter((f) => /^workflow.*\.json$/.test(f));
    for (const f of workflows) await fs.copyFile(path.join(src, f), path.join(dir, f));
    const { reviewedAt: _r, jobId: _j, ...rest } = record;
    const mirrored: AssetRecord = {
      ...rest,
      version: next,
      status: "new",
      note: `Left-right mirror of ${version}. Not generated: the prompt, seed and workflows remake ${version} unmirrored.`,
      mirroredFrom: version,
      files: [...pictures, "final.webp", ...workflows, "record.json"],
      createdAt: new Date().toISOString(),
      secondsTaken: 0,
    };
    await this.library.writeRecord(dir, mirrored);
    return mirrored;
  }
}

function gib(bytes: number): number {
  return Math.round((bytes / 2 ** 30) * 10) / 10;
}
