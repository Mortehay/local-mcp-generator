import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

export function sha256(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

export async function sha256File(file: string): Promise<string> {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(file, { highWaterMark: 8 << 20 })) h.update(chunk as Buffer);
  return h.digest("hex");
}

/** Hashes model files once and remembers them by size and modification time. */
export class ModelHashes {
  private cache: Record<string, { size: number; mtimeMs: number; sha256: string }> = {};
  private loaded = false;
  private pending = new Map<string, Promise<string>>();

  constructor(private modelsDir: string, private cacheFile: string) {}

  private async load(): Promise<void> {
    if (this.loaded) return;
    this.cache = JSON.parse(await fs.readFile(this.cacheFile, "utf8").catch(() => "{}"));
    this.loaded = true;
  }

  /** `rel` is a path under the models folder, like diffusion_models/x.safetensors. */
  async get(rel: string): Promise<string> {
    await this.load();
    const file = path.join(this.modelsDir, rel);
    const st = await fs.stat(file);
    const hit = this.cache[rel];
    if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit.sha256;
    let p = this.pending.get(rel);
    if (!p) {
      p = sha256File(file).then(async (digest) => {
        this.cache[rel] = { size: st.size, mtimeMs: st.mtimeMs, sha256: digest };
        await fs.mkdir(path.dirname(this.cacheFile), { recursive: true });
        await fs.writeFile(this.cacheFile, JSON.stringify(this.cache, null, 1));
        return digest;
      }).finally(() => this.pending.delete(rel));
      this.pending.set(rel, p);
    }
    return p;
  }
}
