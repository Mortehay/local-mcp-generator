import { randomInt } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import type { MusicRequest, SoundRequest } from "./audio-jobs.js";
import type { ActionLog, ActionState } from "./actions.js";
import { currentClient, currentSource, type Source } from "./client.js";
import { brief, type BriefCheck, type Check, Checker, type Verdict } from "./check.js";
import { ComfyUnavailable } from "./comfy.js";
import { previewRequest } from "./concept-preview.js";
import type { Engine } from "./engine.js";
import { checkAgainSeconds, estimate } from "./estimate.js";
import { type ImageRequest, MAX_SEED } from "./image.js";
import type { ConceptRequest, ExpandRequest, Imaginer, LoreRequest } from "./imagine.js";
import { TEXT_MODELS, type TextModel } from "./llm.js";
import type { LeaseRequest, Leases } from "./lease.js";
import type { LoreEntryInput } from "./lore.js";
import type { Job, JobQueue, JobState } from "./jobs.js";
import type { MapRequest } from "./map.js";
import { printFile } from "./print.js";
import { MODEL_WORKFLOWS, type ModelRequest } from "./model.js";
import type { AssetRecord, AssetStatus, Library, PrintInfo } from "./library.js";
import type { AssetType } from "./names.js";
import type { References } from "./references.js";
import { ACTION_TEXT, DIRECTIONS, type SpriteAction, SPRITE_ACTIONS } from "./sprite-actions.js";
import { cellSize, VEHICLE } from "./sprite-frames.js";
import { CLIP_WORKFLOW, missingModels, VIEW_WORKFLOW } from "./sprite-jobs.js";
import { approved, isVehicle, type SpriteAnimate, type SpriteCreate, type SpriteReframe, type SpriteReview, type Sprites, type SpriteSet, type SpriteViews } from "./sprites.js";
import { summarize } from "./usage.js";

export class UserError extends Error {}

/** Which part of a long list to send. */
export interface Page { search: string; limit: number; offset: number }

/** Whether every word of the search is somewhere in these texts, in any order. */
function matches(search: string, ...texts: unknown[]): boolean {
  const all = texts.flat().filter(Boolean).join("\n").toLowerCase();
  return search.toLowerCase().split(/\s+/).every((word) => all.includes(word));
}

/** The actions both the MCP tools and the web page use. */
export class Forge {
  constructor(
    readonly engine: Engine,
    readonly queue: JobQueue,
    readonly library: Library,
    readonly refs: References,
    readonly imaginer: Imaginer,
    readonly actions: ActionLog,
    readonly sprites: Sprites,
    readonly leases: Leases,
    readonly checker: Checker,
  ) {}

  /** Fixes the concept when a job is asked for, so switching to another one leaves waiting jobs alone. */
  private inConcept<T extends { concept?: string }>(req: T): T & { concept: string } {
    return { ...req, concept: this.engine.concepts.get(req.concept).id };
  }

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
    const { concepts } = this.engine;
    return {
      concept: { active: concepts.active.id, title: concepts.active.title, picture: concepts.picture(concepts.active.id).picture, available: concepts.list().map(({ id, title }) => ({ id, title })) },
      comfyui: comfy, textModels, disk, models,
      queue: { waiting: this.queue.queueLength(), running: running ? { id: running.id, type: running.type, step: running.progress.step } : null, direct: await this.actions.directNow() },
      available: ["image", "map", "sound", "music", ...((await missingModels(this.engine, CLIP_WORKFLOW)).length + (await missingModels(this.engine, VIEW_WORKFLOW)).length ? [] : ["sprite"]), ...((await missingModels(this.engine, MODEL_WORKFLOWS.trellis2)).length ? [] : ["model"]), ...(text ? ["text"] : [])],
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
    const request = { ...this.inConcept(req), seed: req.seed ?? randomInt(0, MAX_SEED - 8) };
    return this.queue.submit("image", request, req.count, currentClient(), currentSource());
  }

  async submitMap(req: MapRequest): Promise<Job> {
    await this.requireComfy();
    await this.requireText(req);
    await this.library.assertNameFree(req.name, "map");
    const request = { ...this.inConcept(req), seed: req.seed ?? randomInt(0, MAX_SEED - 8) };
    return this.queue.submit("map", request, req.count, currentClient(), currentSource());
  }

  async submitModel(req: ModelRequest): Promise<Job> {
    await this.requireComfy();
    await this.requireText(req);
    const missing = await missingModels(this.engine, MODEL_WORKFLOWS[req.model]);
    if (missing.length) throw new UserError(`3D models need ${missing.length} model files that aren't on this computer. Run make models-3d on the asset computer.`);
    await this.library.assertNameFree(req.name, "model");
    if (req.picture) await this.refs.load(req.picture);
    const request = { ...this.inConcept(req), seed: req.seed ?? randomInt(0, MAX_SEED - 8) };
    return this.queue.submit("model", request, req.count, currentClient(), currentSource(), (10 + 20 * req.count) * 60_000);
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
    const request = { ...this.inConcept(req), seed: req.seed ?? randomInt(0, MAX_SEED - 8) };
    return this.queue.submit(type, request, req.count, currentClient(), currentSource());
  }

  /** `checks` says how much to tell about each version's automatic check; lists stay short. */
  jobView(job: Job, checks: "full" | "brief" | "none" = "full") {
    const q = estimate(job, this.queue.running(), this.queue.waiting(), this.engine.currentGroup);
    return {
      id: job.id, type: job.type, state: job.state, error: job.error,
      client: job.client, user: job.user, source: job.source,
      progress: job.progress,
      ...(q ? { queue: q, checkAgainInSeconds: checkAgainSeconds(q.estimatedFinishSeconds) } : {}),
      versions: job.versions.map((v) => {
        const [name, version] = v.split("@") as [string, string];
        const check = checks === "none" ? undefined : this.checker.of(name, version);
        return { name, version, ...(check ? { check: checks === "full" ? check : brief(check) } : {}) };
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
    return this.queue.list(state, limit).map((j) => this.jobView(j, "brief"));
  }

  /** One page of all jobs, newest first, for the web page's History tab. */
  jobHistory({ state, search, limit, offset }: Page & { state?: JobState }) {
    const rows = this.queue.list(state, Number.MAX_SAFE_INTEGER).map((j) => this.jobView(j, "none")).filter((j) => {
      const r = j.request as Record<string, unknown>;
      return matches(search, j.id, j.type, j.state, j.client, j.user, j.error, r.name, r.kind, r.part, r.action, r.directions, r.prompt, r.detail, j.result?.lore);
    });
    return { total: rows.length, jobs: rows.slice(offset, offset + limit) };
  }

  /** Jobs that waited or ran in the last `hours`, plus everything not finished, for the queue timeline. */
  async timeline(hours: number) {
    const now = Date.now(), from = now - hours * 3_600_000;
    const active = (j: Job) => !j.finishedAt || Date.parse(j.finishedAt) >= from;
    const jobs = this.queue.list(undefined, Number.MAX_SAFE_INTEGER).filter(active).map((j) => {
      const v = this.jobView(j, "none");
      const r = j.request as { name?: string; kind?: string; count?: number };
      return {
        id: v.id, type: v.type, state: v.state, client: v.client ?? "local", name: r.name, kind: r.kind ?? (spriteDetail(j) || undefined), count: r.count ?? 1,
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

  /** One page of what anybody did in the last `hours`, newest first: jobs, other changes, and runs sent straight to ComfyUI. */
  async listActions(hours: number, source: Source | "direct" | "unknown" | undefined, { search, limit, offset }: Page) {
    const from = Date.now() - hours * 3_600_000;
    const jobs = this.queue.list(undefined, Number.MAX_SAFE_INTEGER).map((j) => {
      const r = j.request as { name?: string; kind?: string; count?: number };
      const v = this.jobView(j, "none");
      return {
        at: j.createdAt, finishedAt: j.finishedAt, source: j.source as Source | "direct" | undefined, client: j.client, user: j.user, action: `generate ${j.type}`,
        target: r.name, detail: [r.kind, spriteDetail(j), (r.count ?? 1) > 1 ? `×${r.count}` : ""].filter(Boolean).join(" "), state: j.state as ActionState,
        error: j.error, jobId: j.id, versions: v.versions, result: v.result,
      };
    });
    const rows = [...jobs, ...(await this.actions.all())]
      .filter((a) => !a.finishedAt || Date.parse(a.finishedAt) >= from)
      .filter((a) => !source || (a.source ?? "unknown") === source)
      .filter((a) => matches(search, a.action, a.target, a.detail, a.client, a.user, a.source, a.state, a.error))
      .sort((a, b) => b.at.localeCompare(a.at));
    return { total: rows.length, actions: rows.slice(offset, offset + limit) };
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
    if (this.queue.running()?.type === "sprite") throw new UserError("A sprite is being made, and it needs the memory the text model would use. Try again when that job is done.");
    return this.actions.record("expand prompt", undefined, async () => ({ prompts: await this.imaginer.expand(req, { waitMs: 60_000 }) }), `${req.type}: ${req.prompt.slice(0, 80)}`);
  }

  /** A draft of a concept for the owner to read, edit and save. */
  async draftConcept(req: ConceptRequest) {
    if (this.queue.running()?.type === "sprite") throw new UserError("A sprite is being made, and it needs the memory the text model would use. Try again when that job is done.");
    return this.actions.record("draft concept", undefined, () => this.imaginer.writeConcept(req, { waitMs: 60_000 }), req.request.slice(0, 80));
  }

  /** Concept previews waiting or being drawn. */
  private previewJobs(): Job[] {
    return [...this.queue.waiting(), this.queue.running()].filter((j): j is Job => j?.type === "concept");
  }

  /** The concepts for the web page, with the job drawing each preview, by concept. */
  conceptsView() {
    return { ...this.engine.concepts.view(), drawing: Object.fromEntries(this.previewJobs().map((j) => [j.request.name as string, j.id])) };
  }

  /** Queues a concept's preview. Asking again for the same style gives the job already waiting. */
  async submitConceptPreview(id: string): Promise<Job> {
    const request = previewRequest(id, this.engine.concepts.forPreview(id));
    await this.requireComfy();
    return this.previewJobs().find((j) => JSON.stringify(j.request) === JSON.stringify(request))
      ?? this.queue.submit("concept", { ...request }, request.count, currentClient(), currentSource());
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
    return this.queue.submit("lore", this.inConcept(req), 1, currentClient(), currentSource());
  }

  private spriteUrl(name: string, ...parts: string[]): string {
    return `${this.publicUrl}/sprites/${name}/${parts.join("/")}`;
  }

  /** A set as callers see it: the grid with links, without prompts' inner bookkeeping. */
  spriteView(set: SpriteSet) {
    const views = Object.fromEntries(DIRECTIONS.filter((d) => set.views[d]).map((d) => [d, set.views[d]!.map((v) => ({
      version: v.version, status: v.status, note: v.note, detail: v.detail, seed: v.seed, createdAt: v.createdAt, jobId: v.jobId, cutOff: v.cutOff, notTurned: v.notTurned,
      image: this.spriteUrl(set.name, "views", d, `${v.version}.png`),
    }))]));
    const cells = Object.fromEntries(SPRITE_ACTIONS.filter((a) => set.cells[a]).map((a) => [a, Object.fromEntries(DIRECTIONS.filter((d) => set.cells[a]![d]).map((d) => [d, set.cells[a]![d]!.map((c) => ({
      version: c.version, status: c.status, note: c.note, detail: c.detail, seed: c.seed, createdAt: c.createdAt, jobId: c.jobId,
      frames: c.frames, frameMs: c.frameMs, clipFrames: c.clipFrames, seam: c.seam,
      madeFromView: c.view, reversed: c.reversed, cutOff: c.cutOff || undefined,
      viewChanged: Boolean(approved(set.views[d])) && approved(set.views[d])!.version !== c.view,
      preview: this.spriteUrl(set.name, "cells", a, d, c.version, "preview.webp"), strip: this.spriteUrl(set.name, "cells", a, d, c.version, "strip.png"),
    }))]))]));
    const sheets = Object.fromEntries(SPRITE_ACTIONS.filter((a) => DIRECTIONS.some((d) => approved(set.cells[a]?.[d]))).map((a) => [a, {
      png: this.spriteUrl(set.name, "sheets", `${a}.png`), json: this.spriteUrl(set.name, "sheets", `${a}.json`),
      directions: DIRECTIONS.filter((d) => approved(set.cells[a]?.[d])),
    }]));
    const vehicle = isVehicle(set);
    return {
      name: set.name, subject: vehicle ? "vehicle" : "character", source: set.source, description: set.description,
      ...(vehicle ? { facing: set.facing, cameraTilt: set.cameraTilt ?? "high-angle", viewSize: VEHICLE.size, pivot: VEHICLE.pivot } : { height: set.height, cell: cellSize(set.height) }),
      createdAt: set.createdAt, updatedAt: set.updatedAt, views, cells, sheets,
      actions: vehicle ? {} : Object.fromEntries(SPRITE_ACTIONS.map((a) => [a, ACTION_TEXT[a].title])),
      reversedActions: Object.fromEntries(SPRITE_ACTIONS.filter((a) => ACTION_TEXT[a].reverseOf).map((a) => [a, ACTION_TEXT[a].reverseOf])),
    };
  }

  /** Lends the card to another service on this computer; its turn comes through the same queue. */
  async submitLease(req: LeaseRequest): Promise<Job> {
    await this.requireComfy();
    return this.queue.submit("vision", req, 1, currentClient(), currentSource(), req.maxMinutes * 60_000);
  }

  async listSprites() {
    return (await this.sprites.list()).map((s) => ({
      name: s.name, subject: s.subject ?? "character", source: s.source, description: s.description, updatedAt: s.updatedAt,
      approvedViews: DIRECTIONS.filter((d) => approved(s.views[d])),
      approvedCells: SPRITE_ACTIONS.flatMap((a) => DIRECTIONS.filter((d) => approved(s.cells[a]?.[d])).map((d) => `${a} ${d}`)),
      waitingForReview: SPRITE_ACTIONS.flatMap((a) => DIRECTIONS.filter((d) => s.cells[a]?.[d]?.length && !approved(s.cells[a]![d])).map((d) => `${a} ${d}`)),
    }));
  }

  async getSprite(name: string) {
    return this.spriteView(await this.sprites.get(name));
  }

  createSprite(input: SpriteCreate) {
    return this.actions.record("create sprite set", input.name, async () => {
      const source = await this.refs.load(input.source);
      return this.spriteView(await this.sprites.create(input, source.data));
    }, input.source);
  }

  private async submitSprite(part: "views" | "animate", workflow: string, install: string, req: SpriteViews | SpriteAnimate): Promise<Job> {
    await this.requireComfy();
    const missing = await missingModels(this.engine, workflow);
    if (missing.length) throw new UserError(`Sprites need models that aren't on this computer (${missing.length} files). Run ${install} on the asset computer.`);
    const total = req.directions.length * req.count;
    const request = { ...req, part, seed: req.seed ?? randomInt(0, MAX_SEED - 8) };
    // Up to 24 clips of several minutes each: the usual limit would stop a good job.
    const timeoutMs = this.engine.config.jobTimeoutMs * Math.max(1, total);
    return this.queue.submit("sprite", request, total, currentClient(), currentSource(), timeoutMs);
  }

  async submitSpriteViews(req: SpriteViews): Promise<Job> {
    if (isVehicle(await this.sprites.get(req.name)) && req.redoFront) throw new UserError("redoFront is for characters. A vehicle has no front view: it is turned from its own picture.");
    return this.submitSprite("views", VIEW_WORKFLOW, "make models-turn", req);
  }

  async submitSpriteAnimate(req: SpriteAnimate): Promise<Job> {
    const set = await this.sprites.get(req.name);
    if (isVehicle(set)) throw new UserError(`${req.name} is a vehicle, and vehicles have still views only: the actions are movements of a body. Move the picture in the game instead.`);
    const act = ACTION_TEXT[req.action];
    if (act.reverseOf) {
      const missing = req.directions.filter((d) => !approved(set.cells[act.reverseOf!]?.[d]));
      if (missing.length) throw new UserError(`${req.action} is ${act.reverseOf} played backwards, and ${req.name} has no approved ${act.reverseOf} for ${missing.join(", ")}. Make that first, then the owner approves it.`);
      return this.queue.submit("sprite", { ...req, count: 1, seed: 0, part: "animate" }, req.directions.length, currentClient(), currentSource());
    }
    const without = req.directions.filter((d) => !approved(set.views[d]));
    if (without.length) throw new UserError(`${req.name} has no approved view for ${without.join(", ")}. Make it with sprite_views, then the owner approves it; an animation starts from that picture.`);
    if (act.pose && (await missingModels(this.engine, VIEW_WORKFLOW)).length) throw new UserError("This action starts from a pose that is drawn first. Run make models-turn on the asset computer.");
    return this.submitSprite("animate", CLIP_WORKFLOW, "make models-animate", req);
  }

  reviewSprite(r: SpriteReview) {
    const target = `${r.name} ${r.action ?? "view"} ${r.direction} ${r.version}`;
    return this.actions.record(r.status === "approved" ? "approve sprite" : "reject sprite", target, async () => this.spriteView(await this.sprites.review(r)), r.note);
  }

  reframeSprite(r: SpriteReframe) {
    return this.actions.record("re-pick sprite frames", `${r.name} ${r.action} ${r.direction} ${r.version}`, async () => ({ version: await this.sprites.reframe(r) }));
  }

  spriteSheet(name: string, action: SpriteAction) {
    return this.sprites.sheet(name, action);
  }

  async listAssets(filter: { type?: AssetType; kind?: string; status?: AssetStatus; search?: string }) {
    const records = await this.library.list(filter);
    const byName = new Map<string, { name: string; type: AssetType; kind: string; versions: { version: string; status: AssetStatus; createdAt: string; check?: BriefCheck }[] }>();
    for (const r of records) {
      const e = byName.get(r.name) ?? { name: r.name, type: r.type, kind: r.kind, versions: [] };
      e.versions.push({ version: r.version, status: r.status, createdAt: r.createdAt, check: brief(this.checker.of(r.name, r.version)) });
      byName.set(r.name, e);
    }
    return [...byName.values()];
  }

  /** One page of versions for the web page's Library tab: by name, each name's newest version first. */
  async libraryPage({ type, status, check, search, limit, offset }: Page & { type?: AssetType; status?: AssetStatus; check?: Verdict }) {
    const byName = new Map<string, AssetRecord[]>();
    for (const r of await this.library.list({ type, status })) {
      if (check && this.checker.of(r.name, r.version)?.verdict !== check) continue;
      if (matches(search, `${r.name}@${r.version}`, r.type, r.kind, r.status, r.prompt, r.note)) byName.set(r.name, [r, ...(byName.get(r.name) ?? [])]);
    }
    const rows = [...byName.values()].flat();
    return {
      total: rows.length,
      versions: rows.slice(offset, offset + limit).map((r) => ({ name: r.name, version: r.version, type: r.type, kind: r.kind, status: r.status, createdAt: r.createdAt, check: this.checker.of(r.name, r.version) })),
    };
  }

  /** A 3D model as an STL of the asked height, made when asked for, so any model in the library can be printed. */
  async modelPrint(name: string, version: string, heightMm: number): Promise<{ stl: Buffer; info: PrintInfo; url: string; warnings: string[] }> {
    const { record, dir } = await this.library.record(name, version);
    if (record.type !== "model") throw new UserError(`Only 3D models can be printed; "${name}" is a ${record.type}.`);
    const { stl, info } = printFile(await fs.readFile(path.join(dir, "model.glb")), heightMm);
    const warnings = [
      info.closed ? undefined : `The surface has holes (${info.openEdges} open edges). Most slicers can repair it; check the preview there.`,
      info.pieces > 1 ? `It is ${info.pieces} separate pieces. A loose one may float; check the preview in the slicer.` : undefined,
      info.hollows ? `It has ${info.hollows} hollow space${info.hollows > 1 ? "s" : ""} inside. That prints fine on a filament printer; on a resin printer, uncured resin stays trapped in there.` : undefined,
    ].filter((w) => w !== undefined);
    return { stl, info, warnings, url: `${this.publicUrl}/api/assets/${name}/${version}/print.stl?height=${heightMm}` };
  }

  /** `card` asks for the picture on a library card: for a 3D model its front, not all four sides. */
  async getAsset(name: string, version: string, card = false): Promise<{ record: AssetRecord; check?: Check; links: Record<string, string>; preview?: Buffer }> {
    const { record, dir } = await this.library.record(name, version);
    const links = Object.fromEntries(record.files.map((f) => [f, this.fileUrl(name, version, f)]));
    let preview: Buffer | undefined;
    if (record.type === "image" || record.type === "map") {
      const src = ["overlay.png", "transparent.png", "original.png"].find((f) => record.files.includes(f))!;
      preview = await sharp(path.join(dir, src)).resize(768, 768, { fit: "inside", withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
    } else if (record.type === "model") {
      preview = await fs.readFile(path.join(dir, card ? "preview.webp" : "views.webp"));
    } else if (record.files.includes("waveform.png")) {
      preview = await sharp(path.join(dir, "waveform.png")).webp({ quality: 82 }).toBuffer();
    }
    return { record, check: this.checker.of(name, version), links, preview };
  }

  /** What measuring this version found, measuring it now if that hasn't happened yet. */
  async checkAsset(name: string, version: string): Promise<Check> {
    const { record } = await this.library.record(name, version);
    if (!Checker.covers(record.type)) throw new UserError(`Only pictures, maps, sounds and music are checked; "${name}" is a ${record.type}.`);
    return this.checker.run(name, version);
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
    await this.checker.after(`${name}@${next}`);
    return mirrored;
  }
}

function gib(bytes: number): number {
  return Math.round((bytes / 2 ** 30) * 10) / 10;
}

/** "move SE, S" or "views SE" for sprite jobs. */
function spriteDetail(job: Job): string {
  if (job.type !== "sprite") return "";
  const r = job.request as { part?: string; action?: string; directions?: string[] };
  return `${r.part === "views" ? "views" : r.action} ${(r.directions ?? []).join(", ")}`;
}
