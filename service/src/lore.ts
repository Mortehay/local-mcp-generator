import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { log } from "./log.js";
import { Name, safeJoin } from "./names.js";

export const LORE_KINDS = ["world", "place", "character", "faction", "creature", "item", "event", "story", "note"] as const;
export type LoreKind = (typeof LORE_KINDS)[number];

export const LoreEntryInput = z.object({
  name: Name.describe("Entry name, lower-case with dashes, e.g. brass-quarter"),
  title: z.string().min(1).max(120),
  kind: z.enum(LORE_KINDS),
  text: z.string().min(1).max(20_000),
});
export type LoreEntryInput = z.infer<typeof LoreEntryInput>;

export interface LoreEntry extends LoreEntryInput {
  /** Written by a person (owner) or by the lore model (imagined). */
  source: "owner" | "imagined";
  jobId?: string;
  createdAt: string;
  updatedAt: string;
}

export class LoreNotFound extends Error {}

/** World facts, places, characters and stories, one JSON file each in data/lore. Older texts go to data/lore/history. */
export class Lore {
  readonly dir: string;

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, "lore");
  }

  private file(name: string): string {
    return safeJoin(this.dir, `${Name.parse(name)}.json`);
  }

  async list(): Promise<LoreEntry[]> {
    const files = await fs.readdir(this.dir).catch(() => [] as string[]);
    const out: LoreEntry[] = [];
    for (const f of files.filter((x) => x.endsWith(".json"))) {
      try { out.push(JSON.parse(await fs.readFile(path.join(this.dir, f), "utf8"))); } catch { /* skip a torn file */ }
    }
    return out.sort((a, b) => LORE_KINDS.indexOf(a.kind) - LORE_KINDS.indexOf(b.kind) || a.title.localeCompare(b.title));
  }

  async get(name: string): Promise<LoreEntry> {
    try {
      return JSON.parse(await fs.readFile(this.file(name), "utf8"));
    } catch {
      throw new LoreNotFound(`No lore entry named "${name}".`);
    }
  }

  async exists(name: string): Promise<boolean> {
    return fs.access(this.file(name)).then(() => true, () => false);
  }

  /** Creates or replaces an entry; a replaced text is kept in history/<name>.jsonl. */
  async write(input: LoreEntryInput, source: LoreEntry["source"], jobId?: string): Promise<LoreEntry> {
    const e = LoreEntryInput.parse(input);
    const old = await this.get(e.name).catch(() => undefined);
    const now = new Date().toISOString();
    const entry: LoreEntry = { ...e, source, ...(jobId ? { jobId } : {}), createdAt: old?.createdAt ?? now, updatedAt: now };
    await fs.mkdir(this.dir, { recursive: true });
    if (old) await this.keepHistory(old);
    const file = this.file(e.name);
    await fs.writeFile(file + ".tmp", JSON.stringify(entry, null, 2));
    await fs.rename(file + ".tmp", file);
    log("lore.write", { name: e.name, source, replaced: Boolean(old) });
    return entry;
  }

  /** Removes an entry; its last text stays in history. */
  async remove(name: string): Promise<void> {
    const old = await this.get(name);
    await this.keepHistory(old);
    await fs.rm(this.file(name));
    log("lore.remove", { name });
  }

  private async keepHistory(entry: LoreEntry): Promise<void> {
    const dir = path.join(this.dir, "history");
    await fs.mkdir(dir, { recursive: true });
    await fs.appendFile(safeJoin(dir, `${entry.name}.jsonl`), JSON.stringify({ ...entry, keptAt: new Date().toISOString() }) + "\n");
  }

  /** The lore as one text for a model, world entries first, cut to about `maxChars`. */
  async context(maxChars: number): Promise<string> {
    const parts: string[] = [];
    let used = 0;
    for (const e of await this.list()) {
      const block = `## ${e.title} (${e.kind})\n${e.text.trim()}`;
      if (used + block.length > maxChars) {
        const room = maxChars - used;
        if (room > 300) parts.push(block.slice(0, room) + " …");
        break;
      }
      parts.push(block);
      used += block.length + 2;
    }
    return parts.join("\n\n");
  }
}
