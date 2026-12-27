import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { AssetStatus, ModelUse } from "./library.js";
import { clientRefField, Name, ReferenceId, safeJoin, Version, versionLabel } from "./names.js";
import { type ActionChoice, ACTION_TEXT, actionText, type ActionText, CAMERA_TILTS, type CellKey, cellKey, DIRECTIONS, type Direction, SPRITE_ACTIONS, type SpriteAction } from "./sprite-actions.js";
import { animation, cellSize, Motion, packRows, placeVehicle, type Pick, pickLoop, pickOnce, pickWhole, pivot, toCell, touchesEdge } from "./sprite-frames.js";

const Direction = z.enum(DIRECTIONS);
const Action = z.enum(SPRITE_ACTIONS);
const Directions = z.array(Direction).min(1).max(8).refine((d) => new Set(d).size === d.length, "each direction only once");
const FrameCount = z.number().int().min(4).max(8);
const Detail = z.string().max(400).optional();
const Label = Name.max(32).optional().describe("Only with do-something: a name for this custom action, e.g. hammer, so several can live in one set, each with its own cells and sheet");
const labelled = (r: { action?: string; label?: string }) => r.label === undefined || r.action === "do-something";
const LABEL_RULE = { path: ["label"], message: "works only with action do-something" };
const Seed = z.number().int().min(0).max(2 ** 48).optional().describe("Omit to let the service choose and record one");

export const SpriteCreate = z.object({
  name: Name.describe("Sprite set name, lower-case with dashes, e.g. blacksmith"),
  subject: z.enum(["character", "vehicle"]).default("character").describe("vehicle: a car, wagon or machine, for still views only; it can't be animated"),
  source: ReferenceId.describe("The picture of the character or vehicle: a library image as name@v001, or a name uploaded with PUT /references/{name}. The whole subject, only one, plain background."),
  description: z.string().min(3).max(300).describe("Who or what it is, as a phrase that fits before a verb: 'a stocky bearded blacksmith holding a hammer'"),
  height: z.number().int().min(32).max(448).default(256).describe("The character's height in the sprite, in pixels; not used for vehicles"),
  facing: Direction.optional().describe("Vehicles only, and required for them: where the front of the vehicle points in the picture, e.g. SW for lower left. Views that come out unturned are found with it"),
  cameraTilt: z.enum(CAMERA_TILTS).optional().describe("Vehicles only: how high the camera stands, for every view of the set. Default high-angle, for a road seen from above"),
}).refine((r) => r.subject === "vehicle" || r.cameraTilt === undefined, { path: ["cameraTilt"], message: "works only with subject vehicle" })
  .refine((r) => (r.subject === "vehicle") === (r.facing !== undefined), { path: ["facing"], message: "say where the front of the vehicle points in the picture, e.g. SW for lower left; leave it out for a character" });
export type SpriteCreate = z.infer<typeof SpriteCreate>;

export const SpriteViews = z.object({
  name: Name,
  directions: Directions.describe("Where the character or vehicle is heading on screen: W looks left, S towards the viewer, N away. SE is down-right, NE up-right"),
  count: z.number().int().min(1).max(3).default(1).describe("Versions per direction"),
  detail: Detail.describe("A correction for this try, e.g. 'the hammer is visible in his far hand'"),
  redoFront: z.boolean().default(false).describe("Draw the straight front view again first; every other view is turned from it. Characters only: a vehicle is turned from its own picture"),
  seed: Seed,
  ...clientRefField,
});
export type SpriteViews = z.infer<typeof SpriteViews>;

export const SpriteAnimate = z.object({
  name: Name,
  action: Action,
  label: Label,
  loop: z.boolean().optional().describe("Only with do-something: the movement repeats, like walking"),
  stays: z.boolean().optional().describe("Only with do-something: it ends in its last pose instead of going back to the stance"),
  directions: Directions,
  frames: FrameCount.default(8),
  count: z.number().int().min(1).max(3).default(1).describe("Versions per direction, to pick the best from; always 1 for close and ladder-down"),
  detail: Detail.describe("What exactly happens, or a correction, e.g. 'raises the hammer higher'. Required for do-something, as a phrase after the character: 'hammers on an anvil'"),
  seed: Seed,
  ...clientRefField,
}).refine((r) => r.action !== "do-something" || (r.detail?.trim().length ?? 0) >= 3, { path: ["detail"], message: "do-something needs a detail that says what the character does" })
  .refine(labelled, LABEL_RULE)
  .refine((r) => r.action === "do-something" || (!r.loop && !r.stays), { path: ["action"], message: "loop and stays work only with do-something; the other actions have their own ending" })
  .refine((r) => !(r.loop && r.stays), { path: ["stays"], message: "give either loop or stays" });
export type SpriteAnimate = z.infer<typeof SpriteAnimate>;

export const SpriteReview = z.object({
  name: Name,
  action: Action.optional().describe("Leave out to review a view instead of an animation"),
  label: Label,
  direction: Direction,
  version: Version,
  status: z.enum(["approved", "rejected"]),
  note: z.string().max(1000).optional(),
}).refine(labelled, LABEL_RULE);
export type SpriteReview = z.infer<typeof SpriteReview>;

export const SpriteReframe = z.object({
  name: Name, action: Action, label: Label, direction: Direction, version: Version,
  count: FrameCount.optional().describe("Let the service pick this many frames"),
  frames: z.array(z.number().int().min(0).max(200)).min(4).max(8).optional().describe("Or name the clip's frames yourself, counted from 0"),
}).refine((r) => (r.count === undefined) !== (r.frames === undefined), "give either count or frames").refine(labelled, LABEL_RULE);
export type SpriteReframe = z.infer<typeof SpriteReframe>;

interface Made {
  version: string;
  status: AssetStatus;
  note: string;
  prompt: string;
  detail?: string;
  seed: number;
  models: ModelUse[];
  jobId?: string;
  createdAt: string;
  reviewedAt?: string;
}
export interface ViewVersion extends Made {
  /** The front view it was turned from; a vehicle is turned from its source picture. */
  front?: string;
  /** A vehicle that touches the edge of the picture. */
  cutOff?: boolean;
  /** A vehicle that still seems to point the way its source picture does, after several tries. */
  notTurned?: boolean;
}
export interface CellVersion extends Made, Pick {
  /** The version whose folder holds the clip; re-picked versions share it. */
  clip: string;
  clipFrames: number;
  /** The base view it was made from. */
  view: string;
  /** How a do-something was asked to end; unset means back in the stance. */
  loop?: boolean;
  stays?: boolean;
  /** For an action that is another one played backwards: which version of that one. */
  reversed?: string;
  /** The character touches the edge of the picture in some chosen frame. */
  cutOff?: boolean;
}

export interface SpriteSet extends SpriteCreate {
  createdAt: string;
  updatedAt: string;
  /** Fixed with the first front view, or a vehicle's first diagonal view, so everything made after has the same size. */
  scale?: number;
  fronts: { version: string; seed: number; createdAt: string }[];
  views: Partial<Record<Direction, ViewVersion[]>>;
  cells: Partial<Record<CellKey, Partial<Record<Direction, CellVersion[]>>>>;
}

export class SpriteNotFound extends Error {}
export class SpriteRefused extends Error {}

export const isVehicle = (set: SpriteSet): boolean => set.subject === "vehicle";

/** The set's filled rows: the actions in their usual order, then the labelled ones by name. */
export const cellKeys = (set: SpriteSet): CellKey[] => [
  ...SPRITE_ACTIONS.filter((a) => set.cells[a]),
  ...(Object.keys(set.cells) as CellKey[]).filter((k) => k.includes(".")).sort(),
];
/** The action and label a row stands for. */
export function rowOf(key: CellKey): { action: SpriteAction; label?: string } {
  const [action, label] = key.split(".") as [SpriteAction, string?];
  return label ? { action, label } : { action };
}

export const approved = <T extends Made>(versions: T[] | undefined): T | undefined => versions?.find((v) => v.status === "approved");

const nextVersion = (versions: { version: string }[]): string => versionLabel(Math.max(0, ...versions.map((v) => Number(v.version.slice(1)))) + 1);

const frameFile = (i: number) => `${String(i).padStart(3, "0")}.png`;

/**
 * Sprite sets, one folder each in data/sprites: set.json, front/, views/<direction>/ and cells/<action>/<direction>/<version>/.
 * A set is a grid of actions and directions; any cell can be missing, added or made again on its own.
 */
export class Sprites {
  readonly root: string;
  private saving = new Map<string, Promise<unknown>>();

  constructor(dataDir: string) {
    this.root = path.join(dataDir, "sprites");
  }

  path(name: string, ...parts: string[]): string {
    return safeJoin(this.root, Name.parse(name), ...parts);
  }

  async get(name: string): Promise<SpriteSet> {
    try {
      return JSON.parse(await fs.readFile(this.path(name, "set.json"), "utf8"));
    } catch {
      throw new SpriteNotFound(`No sprite set named "${name}". Create it with sprite_create.`);
    }
  }

  async list(): Promise<SpriteSet[]> {
    const names = await fs.readdir(this.root).catch(() => [] as string[]);
    const sets = await Promise.all(names.map((n) => this.get(n).catch(() => undefined)));
    return sets.filter((s): s is SpriteSet => Boolean(s)).sort((a, b) => a.name.localeCompare(b.name));
  }

  async create(input: SpriteCreate, source: Buffer): Promise<SpriteSet> {
    return this.inTurn(input.name, async () => {
      if (await this.get(input.name).catch(() => undefined)) throw new SpriteRefused(`A sprite set named "${input.name}" already exists. Add to it, or pick another name.`);
      const now = new Date().toISOString();
      const set: SpriteSet = { ...input, createdAt: now, updatedAt: now, fronts: [], views: {}, cells: {} };
      await fs.mkdir(this.path(input.name), { recursive: true });
      await fs.writeFile(this.path(input.name, "source.png"), source);
      await this.write(set);
      return set;
    });
  }

  private inTurn<T>(name: string, fn: () => Promise<T>): Promise<T> {
    const next = (this.saving.get(name) ?? Promise.resolve()).then(fn, fn);
    this.saving.set(name, next.catch(() => undefined));
    return next;
  }

  private async write(set: SpriteSet): Promise<void> {
    const file = this.path(set.name, "set.json");
    await fs.writeFile(file + ".tmp", JSON.stringify(set, null, 2));
    await fs.rename(file + ".tmp", file);
  }

  private change<T>(name: string, fn: (set: SpriteSet) => Promise<T> | T): Promise<T> {
    return this.inTurn(name, async () => {
      const set = await this.get(name);
      const result = await fn(set);
      set.updatedAt = new Date().toISOString();
      await this.write(set);
      return result;
    });
  }

  addFront(name: string, opaque: Buffer, cutout: Buffer, scale: number, seed: number): Promise<string> {
    return this.change(name, async (set) => {
      const version = nextVersion(set.fronts);
      await fs.mkdir(this.path(name, "front"), { recursive: true });
      await fs.writeFile(this.path(name, "front", `${version}.png`), opaque);
      await fs.writeFile(this.path(name, "front", `${version}-cutout.png`), cutout);
      set.fronts.push({ version, seed, createdAt: new Date().toISOString() });
      set.scale ??= scale;
      return version;
    });
  }

  addView(name: string, direction: Direction, cutout: Buffer, made: Omit<ViewVersion, "version" | "status" | "note" | "createdAt">): Promise<string> {
    return this.change(name, (set) => this.saveView(set, direction, cutout, made));
  }

  private async saveView(set: SpriteSet, direction: Direction, png: Buffer, made: Omit<ViewVersion, "version" | "status" | "note" | "createdAt">): Promise<string> {
    const versions = (set.views[direction] ??= []);
    const version = nextVersion(versions);
    await fs.mkdir(this.path(set.name, "views", direction), { recursive: true });
    await fs.writeFile(this.path(set.name, "views", direction, `${version}.png`), png);
    versions.push({ ...made, version, status: "new", note: "", createdAt: new Date().toISOString() });
    return version;
  }

  addVehicleView(name: string, direction: Direction, cutout: Buffer, made: Omit<ViewVersion, "version" | "status" | "note" | "createdAt" | "cutOff">): Promise<string> {
    return this.change(name, async (set) => {
      const diagonal = direction.length === 2;
      const placed = await placeVehicle(cutout, diagonal, set.scale);
      if (diagonal) set.scale ??= placed.scale;
      return this.saveView(set, direction, placed.png, { ...made, cutOff: placed.cutOff || undefined });
    });
  }

  addCell(
    name: string, action: CellKey, direction: Direction, clip: Buffer[], pick: Pick,
    made: Omit<CellVersion, "version" | "status" | "note" | "createdAt" | "clip" | "clipFrames" | "cutOff" | keyof Pick>,
  ): Promise<string> {
    return this.change(name, async (set) => {
      const versions = ((set.cells[action] ??= {})[direction] ??= []);
      const version = nextVersion(versions);
      const dir = this.path(name, "cells", action, direction, version, "clip");
      await fs.mkdir(dir, { recursive: true });
      await Promise.all(clip.map((f, i) => fs.writeFile(path.join(dir, frameFile(i)), f)));
      const cell: CellVersion = { ...made, ...pick, version, clip: version, clipFrames: clip.length, status: "new", note: "", createdAt: new Date().toISOString() };
      await this.render(set, action, direction, cell);
      versions.push(cell);
      return version;
    });
  }

  /** Makes a cell from the approved one of the action it reverses, with that one's frames when the number matches. */
  async addReversed(name: string, action: SpriteAction, direction: Direction, count: number, jobId: string): Promise<string> {
    const set = await this.get(name), of = ACTION_TEXT[action].reverseOf!;
    const from = approved(set.cells[of]?.[direction]);
    if (!from) throw new SpriteRefused(`${name} has no approved ${of} ${direction}, which ${action} is made from.`);
    const clip = await this.readClip(set, of, direction, from);
    const pick = from.frames.length === count ? mirrorPick(from, clip.length) : pickFrames(await Motion.of([...clip].reverse()), { action }, count);
    return this.addCell(name, action, direction, clip.reverse(), pick, { prompt: from.prompt, detail: from.detail, seed: from.seed, models: from.models, jobId, view: from.view, reversed: `${of} ${from.version}` });
  }

  private readClip(set: SpriteSet, action: CellKey, direction: Direction, cell: CellVersion): Promise<Buffer[]> {
    const dir = this.clipDir(set, action, direction, cell);
    return Promise.all(Array.from({ length: cell.clipFrames }, (_, i) => fs.readFile(path.join(dir, frameFile(i)))));
  }

  private find(set: SpriteSet, action: CellKey, direction: Direction, version: string): CellVersion {
    const cell = set.cells[action]?.[direction]?.find((v) => v.version === version);
    if (!cell) throw new SpriteNotFound(`${set.name} has no ${action} ${direction} ${version}.`);
    return cell;
  }

  private clipDir(set: SpriteSet, action: CellKey, direction: Direction, cell: CellVersion): string {
    return this.path(set.name, "cells", action, direction, cell.clip, "clip");
  }

  /** Writes a cell's chosen frames in game size: a strip for the sheet and an animation to look at. */
  private async render(set: SpriteSet, action: CellKey, direction: Direction, cell: CellVersion): Promise<void> {
    const size = cellSize(set.height), from = this.clipDir(set, action, direction, cell);
    const pictures = await Promise.all(cell.frames.map((i) => fs.readFile(path.join(from, frameFile(i)))));
    cell.cutOff = await touchesEdge(pictures);
    const frames = await Promise.all(pictures.map((p) => toCell(p, size)));
    const dir = this.path(set.name, "cells", action, direction, cell.version);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "strip.png"), await packRows([frames], size));
    await fs.writeFile(path.join(dir, "preview.webp"), await animation(frames, size, cell.frameMs));
  }

  /** A new version with other frames of the same clip; nothing is generated. */
  reframe(r: SpriteReframe): Promise<string> {
    return this.change(r.name, async (set) => {
      const key = cellKey(r), old = this.find(set, key, r.direction, r.version);
      if (r.frames?.some((i) => i >= old.clipFrames)) throw new SpriteRefused(`This clip has frames 0 to ${old.clipFrames - 1}.`);
      const versions = set.cells[key]![r.direction]!;
      let pick: Pick;
      if (r.frames) pick = { frames: r.frames, frameMs: old.frameMs };
      else {
        pick = pickFrames(await Motion.of(await this.readClip(set, key, r.direction, old)), { action: r.action, loop: old.loop, stays: old.stays }, r.count!);
      }
      const { reviewedAt: _r, seam: _s, ...rest } = old;
      const cell: CellVersion = { ...rest, ...pick, version: nextVersion(versions), status: "new", note: `Other frames of ${old.version}`, createdAt: new Date().toISOString() };
      await this.render(set, key, r.direction, cell);
      versions.push(cell);
      return cell.version;
    });
  }

  /** Approving a version makes it the one in use; the one before it goes back to "new" and can be approved again. */
  review(r: SpriteReview): Promise<SpriteSet> {
    return this.change(r.name, (set) => {
      const versions: Made[] | undefined = r.action ? set.cells[cellKey({ action: r.action, label: r.label })]?.[r.direction] : set.views[r.direction];
      const target = versions?.find((v) => v.version === r.version);
      if (!target) throw new SpriteNotFound(`${r.name} has no ${r.action ? cellKey({ action: r.action, label: r.label }) : "view"} ${r.direction} ${r.version}.`);
      if (r.status === "approved") for (const v of versions!) if (v.status === "approved") v.status = "new";
      target.status = r.status;
      if (r.note !== undefined) target.note = r.note;
      target.reviewedAt = new Date().toISOString();
      return set;
    });
  }

  /** One action's approved directions as a sheet, one row each, with frame data in Aseprite's JSON format. */
  async sheet(name: string, action: CellKey): Promise<{ png: Buffer; json: Record<string, unknown> }> {
    const set = await this.get(name);
    const rows = DIRECTIONS.flatMap((direction) => {
      const cell = approved(set.cells[action]?.[direction]);
      return cell ? [{ direction, cell }] : [];
    });
    if (!rows.length) throw new SpriteNotFound(`${name} has no approved ${action} animation yet, so there is no sheet.`);
    const size = cellSize(set.height), at = pivot(size);
    const loops = (cell: CellVersion) => actionText({ action: rowOf(action).action, loop: cell.loop, stays: cell.stays }).loop;
    const strips = await Promise.all(rows.map(({ direction, cell }) => fs.readFile(this.path(name, "cells", action, direction, cell.version, "strip.png"))));
    const columns = Math.max(...rows.map((r) => r.cell.frames.length));
    const png = await packRows(strips.map((s) => [s]), size, columns);
    const frames: Record<string, unknown>[] = [];
    const frameTags: Record<string, unknown>[] = [];
    rows.forEach(({ direction, cell }, y) => {
      frameTags.push({ name: `${action}-${direction}`, from: frames.length, to: frames.length + cell.frames.length - 1, direction: "forward", ...(loops(cell) ? {} : { repeat: "1" }) });
      cell.frames.forEach((_, x) => frames.push({
        filename: `${action}-${direction}-${x}`, frame: { x: x * size, y: y * size, w: size, h: size }, rotated: false, trimmed: false,
        spriteSourceSize: { x: 0, y: 0, w: size, h: size }, sourceSize: { w: size, h: size }, duration: cell.frameMs,
      }));
    });
    const json = {
      frames,
      meta: {
        app: "forge-assets", version: "1", image: `${name}-${action}.png`, format: "RGBA8888", size: { w: columns * size, h: rows.length * size }, scale: "1",
        frameTags,
        slices: [{ name: "feet", keys: [{ frame: 0, bounds: { x: 0, y: 0, w: size, h: size }, pivot: at }] }],
        forge: {
          set: name, action, loop: rows.every((r) => loops(r.cell)), characterHeight: set.height,
          versions: Object.fromEntries(rows.map((r) => [r.direction, r.cell.version])),
          missing: DIRECTIONS.filter((d) => !rows.some((r) => r.direction === d)),
        },
      },
    };
    return { png, json };
  }
}

export function pickFrames(m: Motion, choice: ActionChoice, count: number): Pick {
  const a: ActionText = actionText(choice);
  if (a.reverseOf) return mirrorPick(pickFrames(m.reversed(), { action: a.reverseOf }, count), m.length);
  if (a.wholeClip) return pickWhole(m, count);
  return a.loop ? pickLoop(m, count, a.pace) : pickOnce(m, count, a.pace, a.stays);
}

/** The same frames when the clip is played backwards. */
function mirrorPick(p: Pick, clipFrames: number): Pick {
  return { frames: p.frames.map((i) => clipFrames - 1 - i).reverse(), frameMs: p.frameMs, seam: p.seam };
}
