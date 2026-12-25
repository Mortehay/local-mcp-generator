import { randomInt } from "node:crypto";
import { z } from "zod";
import type { JobContext } from "./jobs.js";
import type { ChatMessage, Llm } from "./llm.js";
import { LORE_KINDS, type Lore } from "./lore.js";
import { ASSET_TYPES, type AssetType, Name } from "./names.js";

/** Fields every generate_* request has for letting the text model write its prompts. */
export const imagineFields = {
  imagine: z.boolean().default(false).describe(
    "Let the text model write a different, more detailed prompt from this one for each version; each is saved in its version's record. Adds roughly 30-60 s per version.",
  ),
  useLore: z.boolean().default(false).describe("With imagine: let the game's lore shape the details"),
};

/** What each asset type's long prompt should hold, and how long it may be. */
const GUIDES: Record<AssetType, { max: number; guide: string }> = {
  image: {
    max: 2000,
    guide:
      "Write one paragraph of 60 to 120 words describing a single picture: the subject, its pose or action, what it is made of, " +
      "its surroundings, the light, the mood and the framing. Concrete visual detail only. Do not name an art style, medium or artist: " +
      "the style is added separately. No writing, letters or logos in the picture.",
  },
  map: {
    max: 1000,
    guide:
      "Write one paragraph of 30 to 70 words describing the overall look of a top-down map: terrain character, materials of the map itself " +
      "(parchment, ink, stains), weather, colour mood and atmosphere. Do not list places or their positions: they come from a layout. " +
      "Do not name an art style. No writing, names or labels on the map.",
  },
  model: {
    max: 1000,
    guide:
      "Write one paragraph of 40 to 80 words describing a single object or figure that will become a 3D model: its overall shape, its parts, " +
      "what each part is made of, colours and wear. Solid, connected shapes only: no smoke, fire, hair-thin wires, ground or surroundings, " +
      "no light or mood, no action. No writing, letters or logos.",
  },
  sound: {
    max: 1000,
    guide:
      "Write one or two sentences, at most 40 words, describing one sound effect: what makes the sound, the materials, the action, " +
      "how hard or soft, and the space it is heard in. Sound only: no music, no speech.",
  },
  music: {
    max: 1000,
    guide:
      "Write a comma-separated list of 12 to 30 short music tags: genre, instruments, playing style, mood, tempo feel, texture and production. " +
      "Instrumental only: no vocals, no lyrics, no singer.",
  },
};

export const ExpandRequest = z.object({
  type: z.enum(ASSET_TYPES),
  prompt: z.string().min(3).max(1000).describe("The short idea, e.g. 'goblin mechanic fixing a cart'"),
  kind: z.string().max(32).optional().describe("Image or map kind, e.g. creature or world, to fit the description to it"),
  count: z.number().int().min(1).max(3).default(1).describe("How many different long prompts to write"),
  useLore: z.boolean().default(false).describe("Let the game's lore shape the details"),
});
export type ExpandRequest = z.infer<typeof ExpandRequest>;

export const LoreRequest = z.object({
  name: Name.describe("Name of the new entry, e.g. brass-quarter"),
  title: z.string().min(1).max(120),
  kind: z.enum(LORE_KINDS),
  request: z.string().min(3).max(4000).describe("What to write, e.g. 'the history of the Brass Quarter and who rules it now'"),
  length: z.enum(["short", "medium", "long"]).default("medium").describe("About 150, 400 or 800 words"),
});
export type LoreRequest = z.infer<typeof LoreRequest>;

const WORLD = "Forge & Fender: Dark Realm Car Service, a dark-fantasy game about a mechanic's workshop that repairs enchanted vehicles";

export class Imaginer {
  constructor(readonly llm: Llm, readonly lore: Lore) {}

  /** Writes `count` long prompts from one short idea, each told to differ from the ones before it. */
  async expand(r: ExpandRequest, o: { signal?: AbortSignal; jobId?: string; waitMs?: number } = {}): Promise<string[]> {
    const out: string[] = [];
    for (let i = 0; i < r.count; i++) out.push(await this.one(r, out, o));
    return out;
  }

  async one(r: ExpandRequest, earlier: string[], o: { signal?: AbortSignal; jobId?: string; waitMs?: number } = {}): Promise<string> {
    const g = GUIDES[r.type];
    const lore = r.useLore ? await this.lore.context(6000) : "";
    const system = [
      `You write prompts for a ${r.type} generator making assets for ${WORLD}.`,
      g.guide,
      "Invent fresh, specific details so the result is not generic, but keep the idea you are given.",
      "Answer with the prompt only: no title, no quotes, no explanation.",
      lore ? `Stay consistent with the game's lore below and use its details where they fit.\n\n${lore}` : "",
    ].filter(Boolean).join("\n");
    const user = [
      `Idea: ${r.prompt.trim()}`,
      r.kind ? `Kind: ${r.kind}` : "",
      earlier.length ? `Already written, so make this one clearly different in its details, moment and mood:\n${earlier.map((e, i) => `${i + 1}. ${e}`).join("\n")}` : "",
    ].filter(Boolean).join("\n\n");
    const messages: ChatMessage[] = [{ role: "system", content: system }, { role: "user", content: user }];
    const text = await this.llm.chat("writer", messages, { ...o, temperature: 0.95, seed: randomInt(0, 2 ** 31), maxTokens: 300 });
    const clean = tidy(text).slice(0, g.max);
    if (clean.length < 3) throw new Error("The text model returned an empty prompt. Try again.");
    return clean;
  }

  /** Writes a lore entry with the big model, consistent with the lore that exists. */
  async writeLore(r: LoreRequest, o: { signal?: AbortSignal; jobId?: string } = {}): Promise<string> {
    const lore = await this.lore.context(16_000);
    const words = { short: 150, medium: 400, long: 800 }[r.length];
    const system = [
      `You are the lore keeper of ${WORLD}.`,
      "Write in plain, vivid prose. Never contradict the existing lore; build on it, reuse its names, and invent only what it leaves open.",
      "Answer with the entry text only, no title line and no notes about what you did.",
      lore ? `Existing lore:\n\n${lore}` : "There is no lore yet: you are setting its first facts.",
    ].join("\n");
    const user = `Write the ${r.kind} entry "${r.title}", about ${words} words.\n\n${r.request.trim()}`;
    const text = await this.llm.chat("lore", [{ role: "system", content: system }, { role: "user", content: user }],
      { ...o, temperature: 0.8, seed: randomInt(0, 2 ** 31), maxTokens: Math.round(words * 2) });
    const clean = text.trim();
    if (clean.length < 20) throw new Error("The lore model returned almost nothing. Try again with a clearer request.");
    return clean;
  }
}

/** Removes the wrappers models like to add: quotes, a "Prompt:" label, markdown. */
export function tidy(s: string): string {
  const quotes = /^["“'`]+|["”'`]+$/g;
  return s.trim()
    .replace(/[*_#]+/g, "")
    .replace(quotes, "")
    .replace(/^\s*(?:prompt|description)\s*:\s*/i, "")
    .replace(quotes, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** For generate_* with imagine: one long prompt per version, each a checkpointed step. */
export async function imaginedPrompts(
  ctx: JobContext, imaginer: Imaginer, type: AssetType,
  r: { prompt: string; kind?: string; count: number; imagine?: boolean; useLore?: boolean },
): Promise<string[] | undefined> {
  if (!r.imagine) return undefined;
  const out: string[] = [];
  for (let i = 0; i < r.count; i++) {
    out.push(await ctx.step(`imagine ${i + 1}`, async (signal) => {
      await ctx.setState("running", `imagining prompt ${i + 1} of ${r.count}`);
      return imaginer.one({ type, prompt: r.prompt, kind: r.kind, count: 1, useLore: r.useLore ?? false }, out, { signal, jobId: ctx.job.id });
    }));
  }
  return out;
}

/** A lore job: the big model writes one new entry, which is saved as "imagined". */
export function loreRunner(imaginer: Imaginer) {
  return async (ctx: JobContext): Promise<void> => {
    const r = LoreRequest.parse(ctx.job.request);
    const text = await ctx.step("write", async (signal) => {
      await ctx.setState("running", `writing "${r.title}"`);
      return imaginer.writeLore(r, { signal, jobId: ctx.job.id });
    });
    const name = await ctx.step("save", async () => {
      // The name was free when the job was queued; if it was taken since, keep the text under the next free name.
      let name = r.name;
      for (let n = 2; await imaginer.lore.exists(name); n++) name = `${r.name}-${n}`;
      await imaginer.lore.write({ name, title: r.title, kind: r.kind, text }, "imagined", ctx.job.id);
      return name;
    });
    await ctx.setResult({ lore: name });
    await ctx.progress(1, `saved lore entry ${name}`);
  };
}
