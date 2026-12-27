import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { z } from "zod";
import { conceptField } from "./concepts.js";
import type { Engine } from "./engine.js";
import { type Imaginer, imagineFields, imaginedPrompts } from "./imagine.js";
import type { JobContext } from "./jobs.js";
import type { AssetRecord, Library } from "./library.js";
import { Name, ReferenceId } from "./names.js";
import type { References } from "./references.js";
import { addReferences, fill, loadWorkflow, type Graph } from "./workflows.js";

export const IMAGE_KINDS = ["character", "creature", "prop", "vehicle", "icon", "background", "story-panel", "portrait"] as const;
const FIGURE_KINDS = new Set(["character", "creature"]);
export const MAX_SEED = 2 ** 48;

const side = z.number().int().min(256).max(2048).refine((n) => n % 16 === 0, "must be a multiple of 16");

export const ImageRequest = z.object({
  name: Name.describe("Asset name, lower-case with dashes, e.g. rivet-beetle"),
  kind: z.enum(IMAGE_KINDS),
  prompt: z.string().min(3).max(2000).describe("What to draw. The style of the concept is added unless useHouseStyle is false."),
  avoid: z.string().max(500).optional().describe("Things to leave out. Added to the prompt as 'Do not include: …'; this model ignores separate negative prompts."),
  references: z.array(ReferenceId).max(4).optional()
    .describe("Up to 4 reference images: names uploaded with PUT /references/{name}, or earlier images as name@v001"),
  width: side.default(1024),
  height: side.default(1024),
  count: z.number().int().min(1).max(8).default(1).describe("Number of versions to make, each with seed, seed+1, …"),
  seed: z.number().int().min(0).max(MAX_SEED).optional().describe("Omit to let the service choose and record one"),
  transparent: z.boolean().default(false).describe("Also produce a PNG with the background removed, trimmed with 16 px of space"),
  useHouseStyle: z.boolean().default(true).describe("Add the style texts of the concept"),
  ...conceptField,
  ...imagineFields,
});
export type ImageRequest = z.infer<typeof ImageRequest>;

/** The prompt with a concept's texts after it: figures first, for characters and creatures. */
export function styled(prompt: string, kind: string, style?: { figures: string; image: string }): string {
  return [prompt.trim().replace(/[.\s]+$/, ""), FIGURE_KINDS.has(kind) && style?.figures, style?.image].filter(Boolean).join(". ");
}

export function buildImagePrompt(engine: Engine, r: ImageRequest): string {
  const prompt = styled(r.prompt, r.kind, r.useHouseStyle ? engine.concepts.get(r.concept) : undefined);
  return r.avoid?.trim() ? `${prompt}. Do not include: ${r.avoid.trim()}` : prompt;
}

/** Snaps near-solid and near-clear alpha, keeping the picture's size. */
export async function cleanAlpha(rgba: Buffer): Promise<Buffer> {
  const { data, info } = await sharp(rgba).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let i = 3; i < data.length; i += 4) data[i] = data[i]! < 8 ? 0 : data[i]! > 247 ? 255 : data[i]!;
  return sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
}

/** Snaps near-solid and near-clear alpha, trims to the subject and adds a margin. */
export async function cleanCutout(rgba: Buffer, margin = 16): Promise<Buffer> {
  const { data, info } = await sharp(rgba).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4 + 3;
      const a = data[i]!;
      data[i] = a < 8 ? 0 : a > 247 ? 255 : a;
      if (data[i]! > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) throw new Error("Background removal left nothing: the subject could not be found.");
  return sharp(data, { raw: { width, height, channels: 4 } })
    .extract({ left: minX, top: minY, width: maxX - minX + 1, height: maxY - minY + 1 })
    .extend({ top: margin, bottom: margin, left: margin, right: margin, background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

export function imageRunner(engine: Engine, library: Library, refs: References, imaginer: Imaginer) {
  return async (ctx: JobContext): Promise<void> => {
    const r = ImageRequest.parse(ctx.job.request);
    const seed = r.seed!;
    // A concept can be edited while a job waits; a resumed job keeps the prompt it started with.
    const imagined = await imaginedPrompts(ctx, imaginer, "image", r);
    const fullPrompt = await ctx.step("prepare", async () => buildImagePrompt(engine, r));
    const perVersion = imagined && await ctx.step("prepare imagined", async () => imagined.map((p) => buildImagePrompt(engine, { ...r, prompt: p })));
    const promptOf = (i: number) => perVersion?.[i] ?? fullPrompt;
    const base = await loadWorkflow(engine.config.workflowsDir, "image.json");
    const fragment = r.references?.length ? await loadWorkflow(engine.config.workflowsDir, "image-reference.json") : undefined;
    const rmbg = r.transparent ? await loadWorkflow(engine.config.workflowsDir, "rmbg.json") : undefined;
    const comfyVersions = await engine.comfyVersions();

    await ctx.setState("running", "preparing references");
    const loadedRefs: { id: string; data: Buffer; sha256: string }[] = [];
    for (const id of r.references ?? []) loadedRefs.push(await refs.load(id));
    const uploaded: string[] = [];
    for (const ref of loadedRefs) uploaded.push(await engine.comfy.upload(`forge-ref-${ref.sha256.slice(0, 16)}.png`, ref.data));

    await engine.useGroup("image");
    const original = (i: number) => path.join(ctx.workDir, `${i}-original.png`);
    const sentGraph = (i: number) => path.join(ctx.workDir, `${i}-workflow.json`);

    // Leaves the picture and the graph sent in the work folder; returns the seconds it took.
    const generate = (i: number) => ctx.step(`generate ${i + 1}`, async (signal) => {
      const started = Date.now();
      await ctx.setState("running", `generating ${i + 1} of ${r.count}`);
      const graph = fill(structuredClone(base.graph), {
        "prompt.text": promptOf(i),
        "noise.noise_seed": seed + i,
        "sigmas.width": r.width, "sigmas.height": r.height,
        "latent.width": r.width, "latent.height": r.height,
        "save.filename_prefix": `forge/${ctx.job.id}/${i}`,
      });
      if (fragment) addReferences(graph, fragment.graph, uploaded);
      const { promptId, files } = await engine.run(graph, ctx.job.id, signal);
      const out = files[0];
      if (!out) throw new Error("ComfyUI finished but returned no image.");
      await fs.writeFile(original(i), await engine.take(out, promptId));
      await fs.writeFile(sentGraph(i), JSON.stringify(graph, null, 2));
      return (Date.now() - started) / 1000;
    });

    const finish = (i: number, generateSeconds: number) => ctx.step(`version ${i + 1}`, async (signal) => {
      const started = Date.now();
      const png = await fs.readFile(original(i));
      const graph = JSON.parse(await fs.readFile(sentGraph(i), "utf8")) as Graph;
      await ctx.setState("processing", `finishing ${i + 1} of ${r.count}`);
      let cutout: { png: Buffer; graph: Graph } | undefined;
      if (rmbg) {
        await ctx.setState("processing", `removing background ${i + 1} of ${r.count}`);
        const name = await engine.comfy.upload(`forge-${ctx.job.id}-${i}.png`, png);
        const g = fill(structuredClone(rmbg.graph), { "load.image": name, "save.filename_prefix": `forge/${ctx.job.id}/${i}-rmbg` });
        const res = await engine.run(g, ctx.job.id, signal);
        engine.imageModelDisplaced();
        const cut = res.files[0];
        if (!cut) throw new Error("Background removal returned no image.");
        cutout = { png: await cleanCutout(await engine.take(cut, res.promptId)), graph: g };
      }

      const { version, dir } = await library.newVersion("image", r.name);
      const written = ["original.png", "final.webp", "workflow.json"];
      await fs.writeFile(path.join(dir, "original.png"), png);
      await sharp(png).webp({ quality: 90 }).toFile(path.join(dir, "final.webp"));
      await fs.writeFile(path.join(dir, "workflow.json"), JSON.stringify(graph, null, 2));
      const models = await engine.models(graph);
      const workflowFiles = [base, ...(fragment ? [fragment] : [])];
      if (cutout && rmbg) {
        await fs.writeFile(path.join(dir, "transparent.png"), cutout.png);
        await fs.writeFile(path.join(dir, "workflow-rmbg.json"), JSON.stringify(cutout.graph, null, 2));
        written.push("transparent.png", "workflow-rmbg.json");
        models.push(...(await engine.models(cutout.graph)));
        workflowFiles.push(rmbg);
      }

      const record: AssetRecord = {
        name: r.name, type: "image", kind: r.kind, version, status: "new", note: "",
        prompt: promptOf(i), ...(imagined ? { shortPrompt: r.prompt } : {}), avoid: r.avoid, seed: seed + i,
        size: { width: r.width, height: r.height },
        references: loadedRefs.map((x) => ({ id: x.id, sha256: x.sha256 })),
        models,
        workflow: { files: workflowFiles.map((w) => ({ file: w.file, sha256: w.sha256 })), sent: "workflow.json" },
        comfyui: comfyVersions,
        jobId: ctx.job.id,
        files: [...written, "record.json"],
        createdAt: new Date().toISOString(),
        secondsTaken: Math.round(generateSeconds * 10 + (Date.now() - started) / 100) / 10,
      };
      await library.writeRecord(dir, record);
      return `${r.name}@${version}`;
    });
    const keep = async (i: number, label: string) => {
      await ctx.addVersion(label);
      await ctx.progress(i + 1, `finished ${i + 1} of ${r.count}`);
    };

    // Background removal pushes the image model off the card, so a transparent job makes
    // every picture first and removes the backgrounds afterwards: one model swap, not one per version.
    if (rmbg) {
      const seconds: number[] = [];
      for (let i = 0; i < r.count; i++) seconds.push(await generate(i));
      for (let i = 0; i < r.count; i++) await keep(i, await finish(i, seconds[i]!));
    } else {
      for (let i = 0; i < r.count; i++) await keep(i, await finish(i, await generate(i)));
    }
  };
}
