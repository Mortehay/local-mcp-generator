import fs from "node:fs/promises";
import path from "node:path";
import type { MixRequest } from "./mix.js";
import type { Scene, ShowRequest } from "./show.js";
import { ASSET_TYPES, type AssetType, TYPE_DIRS, VERSION_RE, safeJoin, versionLabel } from "./names.js";

export type AssetStatus = "new" | "approved" | "rejected";

export interface ModelUse { file: string; sha256: string; licence: string; source?: string }

export interface AudioInfo {
  loop: boolean;
  /** Not set for speech, which lasts as long as its text. */
  requestedSeconds?: number;
  generatedSeconds?: number;
  sampleRate: number;
  channels: number;
  bpm?: number;
  key?: string;
  /** Integrated loudness; null below 0.4 s, which is too short to measure. */
  lufs: number | null;
  truePeakDb: number;
  samplePeakDb: number;
  note?: string;
}

/** Who speaks, and the words said in voice-sample.wav, which another job can copy the voice from. */
export interface SpeechInfo { voice: string; sameVoiceAs?: string; sampleText: string; parts: SpeechPart[] }
/** One piece of the text and when it is said, in seconds. Paragraphs count from 1. */
export interface SpeechPart { text: string; paragraph: number; start: number; seconds: number }

export interface MeshInfo { triangles: number; vertices: number; textureSize: number; megabytes: number }

/** A model as a file for a 3D printer. `closed` means no holes, so a slicer knows inside from outside. */
export interface PrintInfo {
  widthMm: number; depthMm: number; heightMm: number;
  triangles: number; closed: boolean; openEdges: number; pieces: number;
  /** Closed hollow spaces inside, which a slicer leaves empty. */
  hollows: number;
}

export interface AssetRecord {
  name: string;
  type: AssetType;
  kind: string;
  version: string;
  status: AssetStatus;
  note: string;
  prompt: string;
  /** The short idea the text model wrote this version's prompt from. */
  shortPrompt?: string;
  avoid?: string;
  seed: number;
  size?: { width: number; height: number };
  seconds?: number;
  audio?: AudioInfo;
  speech?: SpeechInfo;
  /** Mixes: what went in and how loud, enough to make it again or with another speech. */
  mix?: Omit<MixRequest, "name">;
  /** Story shows: what went in, enough to make it again, and when each picture is on screen. */
  show?: Omit<ShowRequest, "name" | "clientRef">;
  scenes?: Scene[];
  /** 3D models: what the GLB file holds. */
  mesh?: MeshInfo;
  /** Maps: each place painted into its circle after the layout pass, with its own seed and prompt. */
  places?: { id: string; seed: number; prompt: string }[];
  references: { id: string; sha256: string }[];
  models: ModelUse[];
  workflow: { files: { file: string; sha256: string }[]; sent: string };
  comfyui: { version?: string; pytorch?: string };
  /** Absent for versions made without generating, such as mirrors. */
  jobId?: string;
  /** Mirrors: the version this one is a left-right flip of. */
  mirroredFrom?: string;
  files: string[];
  createdAt: string;
  secondsTaken: number;
  reviewedAt?: string;
}

export class NameTaken extends Error {}
export class NotFound extends Error {}

export class Library {
  readonly root: string;

  constructor(dataDir: string) {
    this.root = path.join(dataDir, "library");
  }

  /** Which type a name already belongs to, if any. Names are unique across the library. */
  async typeOf(name: string): Promise<AssetType | undefined> {
    for (const t of ASSET_TYPES) {
      if (await exists(safeJoin(this.root, TYPE_DIRS[t], name))) return t;
    }
    return undefined;
  }

  async assertNameFree(name: string, type: AssetType): Promise<void> {
    const t = await this.typeOf(name);
    if (t && t !== type) throw new NameTaken(`The name "${name}" is already used by a ${t}. Choose another name.`);
  }

  /** Creates the next version folder. mkdir without `recursive` fails if it exists, so nothing is overwritten. */
  async newVersion(type: AssetType, name: string): Promise<{ version: string; dir: string }> {
    await this.assertNameFree(name, type);
    const nameDir = safeJoin(this.root, TYPE_DIRS[type], name);
    await fs.mkdir(nameDir, { recursive: true });
    for (let attempt = 0; attempt < 1000; attempt++) {
      const versions = await this.versions(type, name);
      const n = versions.length ? Number(versions.at(-1)!.slice(1)) + 1 : 1;
      if (n > 999) throw new Error(`"${name}" has reached v999.`);
      const version = versionLabel(n);
      const dir = safeJoin(nameDir, version);
      try {
        await fs.mkdir(dir);
        return { version, dir };
      } catch (e: any) {
        if (e.code !== "EEXIST") throw e;
      }
    }
    throw new Error("could not allocate a version");
  }

  async versions(type: AssetType, name: string): Promise<string[]> {
    const dir = safeJoin(this.root, TYPE_DIRS[type], name);
    const entries = await fs.readdir(dir).catch(() => [] as string[]);
    return entries.filter((e) => VERSION_RE.test(e)).sort();
  }

  async dir(name: string, version: string): Promise<{ type: AssetType; dir: string }> {
    const type = await this.typeOf(name);
    if (!type) throw new NotFound(`No asset named "${name}".`);
    const dir = safeJoin(this.root, TYPE_DIRS[type], name, version);
    if (!(await exists(path.join(dir, "record.json")))) throw new NotFound(`"${name}" has no finished version ${version}.`);
    return { type, dir };
  }

  async writeRecord(dir: string, record: AssetRecord): Promise<void> {
    const tmp = path.join(dir, "record.json.tmp");
    await fs.writeFile(tmp, JSON.stringify(record, null, 2));
    await fs.rename(tmp, path.join(dir, "record.json"));
  }

  async record(name: string, version: string): Promise<{ record: AssetRecord; dir: string }> {
    const { dir } = await this.dir(name, version);
    return { record: JSON.parse(await fs.readFile(path.join(dir, "record.json"), "utf8")), dir };
  }

  async review(name: string, version: string, status: "approved" | "rejected", note?: string): Promise<AssetRecord> {
    const { record, dir } = await this.record(name, version);
    record.status = status;
    if (note !== undefined) record.note = note;
    record.reviewedAt = new Date().toISOString();
    await this.writeRecord(dir, record);
    return record;
  }

  async list(filter: { type?: AssetType; kind?: string; status?: AssetStatus; search?: string }): Promise<AssetRecord[]> {
    const out: AssetRecord[] = [];
    for (const t of filter.type ? [filter.type] : ASSET_TYPES) {
      const typeDir = path.join(this.root, TYPE_DIRS[t]);
      for (const name of (await fs.readdir(typeDir).catch(() => [] as string[])).sort()) {
        if (filter.search && !name.includes(filter.search.toLowerCase())) continue;
        for (const v of await this.versions(t, name)) {
          const raw = await fs.readFile(path.join(typeDir, name, v, "record.json"), "utf8").catch(() => null);
          if (!raw) continue;
          const r = JSON.parse(raw) as AssetRecord;
          if (filter.kind && r.kind !== filter.kind) continue;
          if (filter.status && r.status !== filter.status) continue;
          out.push(r);
        }
      }
    }
    return out;
  }
}

async function exists(p: string): Promise<boolean> {
  return fs.access(p).then(() => true, () => false);
}
