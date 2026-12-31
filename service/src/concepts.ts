import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import { z } from "zod";
import { log } from "./log.js";
import { Name } from "./names.js";

export class ConceptRefused extends Error {}

const ABOUT = {
  world: "What is being made and its setting; told to the text models that write prompts and lore",
  image: "Added to every picture: medium, line work, shading, colours, light. Style only, no subject",
  figures: "Added to characters and creatures, before the picture style: camera angle, framing, background",
  maps: "Added to maps, instead of the picture style",
  models: "Added to the pictures drawn for 3D models, instead of the picture style: shapes, materials, even light",
};
const text = (k: keyof typeof ABOUT) => z.string().trim().max(1000).default("").describe(ABOUT[k]);
const change = (k: keyof typeof ABOUT) => z.string().trim().max(1000).optional().describe(ABOUT[k]);

/** The look and setting of one project. Every text may be empty; an empty one adds nothing. */
export const ConceptInput = z.strictObject({
  title: z.string().trim().min(1).max(80),
  world: text("world"),
  image: text("image"),
  figures: text("figures"),
  maps: text("maps"),
  models: text("models"),
});
/** The headings presets are shown under, in this order. */
export const PRESET_GROUPS = ["Worlds and stories", "Cartoon and comics", "Games and apps", "Painting", "Drawing", "Print and posters", "Ancient and traditional", "Handmade and toys", "Photo and light", "Card games"] as const;
export const Preset = ConceptInput.extend({ group: z.enum(PRESET_GROUPS) });

/** Only the texts given are changed. */
export const ConceptChange = z.strictObject({
  concept: Name.describe("The concept's id, from concept_list"),
  title: z.string().trim().min(1).max(80).optional(),
  world: change("world"), image: change("image"), figures: change("figures"), maps: change("maps"), models: change("models"),
});
export type ConceptChange = z.infer<typeof ConceptChange>;
export type ConceptTexts = z.infer<typeof ConceptInput>;
export interface Concept extends ConceptTexts { id: string }

/** The picture of a concept in the database, and the texts it was drawn with. */
interface Preview { picture: Buffer; hash: string; image: string; figures: string }
const preview = (picture: Buffer, { image, figures }: { image: string; figures: string }): Preview =>
  ({ picture, hash: createHash("sha256").update(picture).digest("hex").slice(0, 12), image, figures });

export const BLANK: Concept = { id: "blank", title: "Blank", world: "", image: "", figures: "", maps: "", models: "" };

export const conceptField = {
  concept: Name.optional().describe("Work in this concept (style and world) instead of the active one; concept_list lists them. Leave out for the active one"),
};

/** The concepts: Blank, the presets in config/concepts.json, and the owner's own, which are in Postgres with the choice of the active one. */
export class Concepts {
  private pool: pg.Pool;
  private presets = new Map<string, Concept>();
  private groups = new Map<string, string>();
  private own = new Map<string, Concept>();
  private previews = new Map<string, Preview>();
  private activeId = BLANK.id;

  constructor(private databaseUrl: string, private presetFile: string) {
    this.pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
    this.pool.on("error", (e) => log("concepts.database", { error: e.message }));
  }

  async start(): Promise<void> {
    const presets = z.record(Name, Preset).parse(JSON.parse(await fs.readFile(this.presetFile, "utf8")));
    for (const [id, { group, ...c }] of Object.entries(presets)) {
      this.presets.set(id, { id, ...c });
      this.groups.set(id, group);
    }
    try {
      await this.createDatabase();
      await this.pool.query(`CREATE SCHEMA IF NOT EXISTS forge;
        CREATE TABLE IF NOT EXISTS forge.concepts (id text PRIMARY KEY, texts jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
        ALTER TABLE forge.concepts ADD COLUMN IF NOT EXISTS preview bytea, ADD COLUMN IF NOT EXISTS preview_texts jsonb;
        CREATE TABLE IF NOT EXISTS forge.settings (key text PRIMARY KEY, value jsonb NOT NULL)`);
      for (const r of (await this.pool.query("SELECT id, texts, preview, preview_texts FROM forge.concepts")).rows) {
        this.own.set(r.id, { id: r.id, ...ConceptInput.parse(r.texts) });
        if (r.preview && r.preview_texts) this.previews.set(r.id, preview(r.preview, r.preview_texts));
      }
      const active = (await this.pool.query("SELECT value FROM forge.settings WHERE key = 'concept'")).rows[0]?.value;
      if (typeof active === "string" && this.find(active)) this.activeId = active;
      else if (active) log("concepts.missing", { active });
    } catch (e) {
      await this.pool.end();
      throw new Error(`The concepts can't be read from the database: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async stop(): Promise<void> {
    await this.pool.end();
  }

  /** On a new installation nothing has made the database yet. */
  private async createDatabase(): Promise<void> {
    try {
      await this.pool.query("SELECT 1");
    } catch (e) {
      if ((e as { code?: string }).code !== "3D000") throw e;
      const url = new URL(this.databaseUrl), name = url.pathname.slice(1);
      url.pathname = "/postgres";
      const client = new pg.Client({ connectionString: url.href });
      await client.connect();
      try { await client.query(`CREATE DATABASE ${client.escapeIdentifier(name)}`); } finally { await client.end(); }
    }
  }

  private find(id: string): Concept | undefined {
    return id === BLANK.id ? BLANK : this.own.get(id) ?? this.presets.get(id);
  }

  get active(): Concept {
    return this.find(this.activeId)!;
  }

  /** The named concept, or the active one. */
  get(id?: string): Concept {
    if (id === undefined) return this.active;
    const c = this.find(id);
    if (!c) throw new ConceptRefused(`There is no concept named "${id}". There are: ${this.list().map((x) => x.id).join(", ")}.`);
    return c;
  }

  list(): Concept[] {
    const ids = new Set([BLANK.id, ...this.presets.keys(), ...this.own.keys()]);
    return [...ids].map((id) => this.find(id)!);
  }

  /** For the Settings tab: every concept with its texts, and whether it is a preset and has been changed. */
  view() {
    return {
      active: this.activeId, groups: PRESET_GROUPS,
      concepts: this.list().map((c) => ({ ...c, group: this.groups.get(c.id), preset: this.isPreset(c.id), changed: this.presets.has(c.id) && this.own.has(c.id), ...this.picture(c.id) })),
    };
  }

  private isPreset(id: string): boolean {
    return id === BLANK.id || this.presets.has(id);
  }

  /** Where the web page finds the concept's picture, and whether its style has changed since. */
  picture(id: string): { picture?: string; pictureOld?: boolean } {
    const drawn = this.previews.get(id), now = this.get(id);
    if (drawn) return { picture: `/api/concepts/${id}/preview?v=${drawn.hash}`, pictureOld: drawn.image !== now.image || drawn.figures !== now.figures };
    if (!this.isPreset(id)) return {};
    const original = this.presets.get(id);
    return { picture: `/ui/concept-${id}.webp`, pictureOld: Boolean(original && (original.image !== now.image || original.figures !== now.figures)) };
  }

  preview(id: string): Buffer | undefined {
    return this.previews.get(id)?.picture;
  }

  /** The concept to draw a preview of; unchanged presets have theirs. */
  forPreview(id: string): Concept {
    const c = this.get(id);
    if (!this.own.has(id)) throw new ConceptRefused("This preset already has its picture.");
    return c;
  }

  /** Keeps the picture with the concept, so a backup holds both and deleting removes both. */
  async setPreview(id: string, picture: Buffer, { image, figures }: { image: string; figures: string }): Promise<void> {
    const { rowCount } = await this.pool.query("UPDATE forge.concepts SET preview = $2, preview_texts = $3 WHERE id = $1", [id, picture, JSON.stringify({ image, figures })]);
    if (!rowCount) throw new ConceptRefused(`The concept ${id} was deleted before its preview was ready.`);
    this.previews.set(id, preview(picture, { image, figures }));
  }

  async use(id: string): Promise<void> {
    this.get(id);
    await this.pool.query("INSERT INTO forge.settings (key, value) VALUES ('concept', $1) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [JSON.stringify(id)]);
    this.activeId = id;
  }

  /** Saves a new concept under a name made from its title. */
  async create(c: ConceptTexts): Promise<Concept> {
    const slug = c.title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-$/, "") || "concept";
    let id = slug;
    for (let n = 2; this.find(id); n++) id = `${slug}-${n}`;
    return this.write(id, c);
  }

  /** Changes a concept. A changed preset is kept as the owner's own version of it. */
  async save(id: string, c: ConceptTexts): Promise<Concept> {
    if (id === BLANK.id) throw new ConceptRefused("Blank stays empty. Save your texts as a new concept instead.");
    this.get(id);
    return this.write(id, c);
  }

  /** Changes some texts of the owner's own concept; presets are left to the Settings tab. */
  async change({ concept: id, ...texts }: ConceptChange): Promise<Concept> {
    const { id: _, ...now } = this.get(id);
    if (id === BLANK.id || this.presets.has(id)) throw new ConceptRefused(`${id} is a preset, and presets are changed only in the web page's Settings tab. Create a concept of your own instead.`);
    const given = Object.fromEntries(Object.entries(texts).filter(([, v]) => v !== undefined));
    return this.write(id, { ...now, ...given });
  }

  private async write(id: string, c: ConceptTexts): Promise<Concept> {
    await this.pool.query("INSERT INTO forge.concepts (id, texts) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET texts = excluded.texts, updated_at = now()", [id, JSON.stringify(c)]);
    const saved = { id, ...c };
    this.own.set(id, saved);
    return saved;
  }

  /** Deletes the owner's concept, or puts a changed preset back. */
  async remove(id: string): Promise<void> {
    this.get(id);
    if (!this.own.has(id)) throw new ConceptRefused("Presets can't be deleted, and this one hasn't been changed.");
    if (id === this.activeId && !this.presets.has(id)) throw new ConceptRefused("This concept is in use. Choose another one first, then delete it.");
    await this.pool.query("DELETE FROM forge.concepts WHERE id = $1", [id]);
    this.own.delete(id);
    this.previews.delete(id);
  }
}

export const presetFile = (configDir: string) => path.join(configDir, "concepts.json");
