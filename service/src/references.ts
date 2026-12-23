import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { sha256 } from "./hashes.js";
import { Library, NotFound } from "./library.js";
import { safeJoin } from "./names.js";

export const MAX_REFERENCE_BYTES = 20 * 1024 * 1024;
const FORMATS = { png: "png", webp: "webp", jpeg: "jpg" } as const;

export class BadImage extends Error {}
export class ReferenceConflict extends Error {}

export interface ReferenceMeta { name: string; sha256: string; format: string; width: number; height: number; uploadedAt: string }

/** Checks the bytes themselves: magic number first, then a full decode by sharp. */
export async function inspectImage(data: Buffer): Promise<{ format: keyof typeof FORMATS; width: number; height: number }> {
  const magic =
    data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? "png" :
    data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ? "jpeg" :
    data.subarray(0, 4).toString("latin1") === "RIFF" && data.subarray(8, 12).toString("latin1") === "WEBP" ? "webp" :
    undefined;
  if (!magic) throw new BadImage("The file is not a PNG, WebP or JPEG image.");
  try {
    const img = sharp(data, { failOn: "error", limitInputPixels: 64e6 });
    const meta = await img.metadata();
    if (meta.format !== magic || !meta.width || !meta.height) throw new Error("mismatch");
    await img.raw().toBuffer();
    return { format: magic, width: meta.width, height: meta.height };
  } catch {
    throw new BadImage("The file looks like an image but could not be decoded.");
  }
}

export class References {
  readonly root: string;

  constructor(dataDir: string, private library: Library) {
    this.root = path.join(dataDir, "references");
  }

  /** Stores an upload. The same name with different content is refused, so records stay reproducible. */
  async save(name: string, data: Buffer): Promise<ReferenceMeta> {
    const info = await inspectImage(data);
    const digest = sha256(data);
    await fs.mkdir(this.root, { recursive: true });
    const metaFile = safeJoin(this.root, `${name}.json`);
    const old = await fs.readFile(metaFile, "utf8").then((t) => JSON.parse(t) as ReferenceMeta, () => undefined);
    if (old) {
      if (old.sha256 === digest) return old;
      throw new ReferenceConflict(`A different reference is already stored as "${name}". Upload it under a new name.`);
    }
    const meta: ReferenceMeta = { name, sha256: digest, format: info.format, width: info.width, height: info.height, uploadedAt: new Date().toISOString() };
    await fs.writeFile(safeJoin(this.root, `${name}.${FORMATS[info.format]}`), data, { flag: "wx" });
    await fs.writeFile(metaFile, JSON.stringify(meta, null, 2), { flag: "wx" });
    return meta;
  }

  /** Resolves an uploaded reference name, or name@v001 for an existing image version. */
  async load(id: string): Promise<{ id: string; data: Buffer; sha256: string }> {
    const at = id.indexOf("@");
    if (at > 0) {
      const name = id.slice(0, at), version = id.slice(at + 1);
      const { record, dir } = await this.library.record(name, version);
      if (record.type !== "image" && record.type !== "map") throw new NotFound(`"${id}" is a ${record.type}, not an image.`);
      const data = await fs.readFile(path.join(dir, "original.png"));
      return { id, data, sha256: sha256(data) };
    }
    const meta = await fs.readFile(safeJoin(this.root, `${id}.json`), "utf8")
      .then((t) => JSON.parse(t) as ReferenceMeta, () => { throw new NotFound(`No uploaded reference named "${id}". Upload it with PUT /references/${id}.`); });
    const data = await fs.readFile(safeJoin(this.root, `${id}.${FORMATS[meta.format as keyof typeof FORMATS]}`));
    return { id, data, sha256: sha256(data) };
  }
}
