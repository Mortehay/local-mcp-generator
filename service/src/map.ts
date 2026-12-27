import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { z } from "zod";
import { conceptField } from "./concepts.js";
import type { Engine } from "./engine.js";
import { type Imaginer, imagineFields, imaginedPrompts } from "./imagine.js";
import { MAX_SEED } from "./image.js";
import type { JobContext } from "./jobs.js";
import type { AssetRecord, Library } from "./library.js";
import { clientRefField, Name } from "./names.js";
import { addReferences, fill, loadWorkflow } from "./workflows.js";

export const MAP_KINDS = ["world", "region", "hunt-path"] as const;

const unit = z.number().min(0).max(1);
const point = z.tuple([unit, unit]);
const description = z.string().min(3).max(300);

const Ellipse = z.object({
  id: Name, shape: z.literal("ellipse"), x: unit, y: unit,
  rx: z.number().gt(0).max(1).describe("Radius as a share of the width"),
  ry: z.number().gt(0).max(1).describe("Radius as a share of the height"),
  description,
});
const Polygon = z.object({ id: Name, shape: z.literal("polygon"), points: z.array(point).min(3).max(64), description });
const Place = z.object({ id: Name, x: unit, y: unit, description });
const MapPath = z.object({ id: Name, points: z.array(point).min(2).max(64), description });

const side = z.number().int().min(512).max(2048).refine((n) => n % 16 === 0, "must be a multiple of 16");

export const MapRequest = z.object({
  name: Name.describe("Asset name, e.g. world-map"),
  kind: z.enum(MAP_KINDS),
  prompt: z.string().min(3).max(1000).describe("Overall look, e.g. 'hand-drawn map of a green island kingdom'"),
  width: side.default(1536),
  height: side.default(1024),
  areas: z.array(z.discriminatedUnion("shape", [Ellipse, Polygon])).max(24).default([]),
  places: z.array(Place).max(48).default([]),
  paths: z.array(MapPath).max(24).default([]),
  count: z.number().int().min(1).max(8).default(1),
  seed: z.number().int().min(0).max(MAX_SEED).optional(),
  useHouseStyle: z.boolean().default(true).describe("Add the map style text of the concept"),
  ...conceptField,
  ...imagineFields,
  ...clientRefField,
}).superRefine((r, ctx) => {
  const ids = [...r.areas, ...r.places, ...r.paths].map((x) => x.id);
  const dup = ids.find((id, i) => ids.indexOf(id) !== i);
  if (dup) ctx.addIssue({ code: "custom", message: `id "${dup}" is used twice`, path: ["areas"] });
  if (!ids.length) ctx.addIssue({ code: "custom", message: "give at least one area, place or path", path: ["places"] });
});
export type MapRequest = z.infer<typeof MapRequest>;
export type Layout = Pick<MapRequest, "width" | "height" | "areas" | "places" | "paths">;

/** Clearly different area colours, with the names used in the prompt. No browns or black: those are the path lines. */
const COLOURS: [string, string][] = [
  ["red", "#d33a2c"], ["blue", "#2f63d6"], ["green", "#2f9e44"], ["purple", "#8e44c9"],
  ["orange", "#ef8a17"], ["cyan", "#22c3e6"], ["yellow", "#f2d000"], ["magenta", "#e01fd0"],
  ["white", "#ffffff"], ["lime", "#9be22d"], ["navy", "#1b2a6b"], ["pink", "#ff9ec7"],
  ["grey", "#8a8a8a"], ["maroon", "#7a1030"],
];
const colourOf = (i: number) => COLOURS[i % COLOURS.length]!;
const GUIDE_BG = "#e8dcc0";
/** Side of the square cut out around a place, as a share of the map width. */
const CROP = 0.25;
/** Radius of the circle repainted with the place, as a share of the width; inside the 5% tolerance ring. */
const PAINT_R = 0.04;
/** The cut-out is enlarged to this size for painting, so the place gets enough pixels. */
const PLACE_SIZE = 768;

function where(x: number, y: number): string {
  const col = x < 0.34 ? "left" : x > 0.66 ? "right" : "";
  const row = y < 0.34 ? "top" : y > 0.66 ? "bottom" : "";
  if (!col && !row) return "in the centre";
  if (!row) return `on the ${col}`;
  if (!col) return `at the ${row}`;
  return `at the ${row} ${col}`;
}

function centre(a: MapRequest["areas"][number]): [number, number] {
  if (a.shape === "ellipse") return [a.x, a.y];
  const n = a.points.length;
  return [a.points.reduce((s, p) => s + p[0], 0) / n, a.points.reduce((s, p) => s + p[1], 0) / n];
}

const KIND_TEXT: Record<(typeof MAP_KINDS)[number], string> = {
  world: "top-down world map",
  region: "top-down regional map",
  "hunt-path": "top-down trail map of a hunting route",
};

export function buildMapPrompt(engine: Engine, r: MapRequest): string {
  const lines = [
    `Turn this layout sketch into a finished ${KIND_TEXT[r.kind]}: ${r.prompt.trim().replace(/[.\s]+$/, "")}.`,
    "Keep the composition exactly as in the sketch: every coloured shape and line stays in the same place with the same size.",
  ];
  r.areas.forEach((a, i) => { const [x, y] = centre(a); lines.push(`The ${colourOf(i)[0]} area ${where(x, y)} becomes ${a.description}.`); });
  for (const p of r.paths) {
    const a = p.points[0]!, b = p.points.at(-1)!;
    lines.push(`The dark line from ${where(a[0], a[1]).replace(/^(in|on|at) the /, "the ")} to ${where(b[0], b[1]).replace(/^(in|on|at) the /, "the ")} becomes ${p.description}.`);
  }
  lines.push("The plain background becomes natural terrain that fits the map. No flat sketch colours remain visible. No buildings or landmarks other than those described.");
  lines.push(...mapStyle(engine, r));
  lines.push("No text, no letters, no labels, no numbers, no legend, no compass, no frame.");
  return lines.join(" ");
}

/** The concept's map style as a sentence, if there is one. */
function mapStyle(engine: Engine, r: MapRequest): string[] {
  const style = r.useHouseStyle ? engine.concepts.get(r.concept).maps.replace(/[.\s]+$/, "") : "";
  return style ? [`${style}.`] : [];
}

/** Prompt for painting one place into its circle on the finished map. */
export function buildPlacePrompt(engine: Engine, r: MapRequest, place: MapRequest["places"][number]): string {
  const lines = [
    `A detail of a ${KIND_TEXT[r.kind]}: ${place.description.trim().replace(/[.\s]+$/, "")}, seen from above, small, sitting naturally in the surrounding terrain.`,
    "Match the surrounding colours, line work and lighting.",
  ];
  lines.push(...mapStyle(engine, r));
  lines.push("No text, no letters, no labels, no numbers.");
  return lines.join(" ");
}

const px = (v: number, size: number) => (v * size).toFixed(1);
const pts = (points: [number, number][], w: number, h: number) => points.map(([x, y]) => `${px(x, w)},${px(y, h)}`).join(" ");

function shapes(l: Layout, mode: "guide" | "overlay"): string {
  const { width: w, height: h } = l;
  const lw = Math.max(3, w * 0.006);
  const out: string[] = [];
  l.areas.forEach((a, i) => {
    const c = colourOf(i)[1];
    const style = mode === "guide" ? `fill="${c}" stroke="none"` : `fill="${c}" fill-opacity="0.12" stroke="${c}" stroke-width="${lw}"`;
    out.push(a.shape === "ellipse"
      ? `<ellipse cx="${px(a.x, w)}" cy="${px(a.y, h)}" rx="${px(a.rx, w)}" ry="${px(a.ry, h)}" ${style}/>`
      : `<polygon points="${pts(a.points, w, h)}" ${style}/>`);
  });
  for (const p of l.paths) {
    out.push(mode === "guide"
      ? `<polyline points="${pts(p.points, w, h)}" fill="none" stroke="#3b2a1a" stroke-width="${lw * 1.5}" stroke-linecap="round" stroke-linejoin="round"/>`
      : `<polyline points="${pts(p.points, w, h)}" fill="none" stroke="#000" stroke-width="${lw + 4}" stroke-opacity="0.6"/>` +
        `<polyline points="${pts(p.points, w, h)}" fill="none" stroke="#fff" stroke-width="${lw}" stroke-dasharray="${lw * 3} ${lw * 2}"/>`);
  }
  if (mode === "overlay") for (const p of l.places) {
    const cx = px(p.x, w), cy = px(p.y, h);
    // The ring is the 5%-of-width tolerance the game allows for a place.
    out.push(`<circle cx="${cx}" cy="${cy}" r="${(w * 0.05).toFixed(1)}" fill="none" stroke="#000" stroke-width="${lw + 3}" stroke-opacity="0.6"/>`,
        `<circle cx="${cx}" cy="${cy}" r="${(w * 0.05).toFixed(1)}" fill="none" stroke="#ff0" stroke-width="${lw}"/>`,
      `<circle cx="${cx}" cy="${cy}" r="${lw * 1.2}" fill="#ff0" stroke="#000" stroke-width="2"/>`);
  }
  return out.join("");
}

/** Plain picture of the areas and paths. Places are painted in afterwards, one by one. */
export function guidePng(l: Layout): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${l.width}" height="${l.height}"><rect width="100%" height="100%" fill="${GUIDE_BG}"/>${shapes(l, "guide")}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

/** The layout drawn over the art: area outlines, dashed paths, and a 5% ring around each place. */
export async function overlayPng(art: Buffer, l: Layout): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${l.width}" height="${l.height}">${shapes(l, "overlay")}</svg>`;
  const base = await sharp(art).resize(l.width, l.height, { fit: "fill" }).toBuffer();
  return sharp(base).composite([{ input: Buffer.from(svg) }]).png().toBuffer();
}

const circleSvg = (size: number, cx: number, cy: number, r: number, blur = 0) =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">` +
    (blur ? `<defs><filter id="b"><feGaussianBlur stdDeviation="${blur.toFixed(1)}"/></filter></defs>` : "") +
    `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" fill="#fff"${blur ? ' filter="url(#b)"' : ""}/></svg>`);

/** Where a place's cut-out sits on the map, and where the place is inside it. */
export function placeCrop(l: Layout, p: { x: number; y: number }) {
  const side = Math.min(l.width, l.height, Math.round(l.width * CROP));
  const left = Math.min(Math.max(0, Math.round(p.x * l.width - side / 2)), l.width - side);
  const top = Math.min(Math.max(0, Math.round(p.y * l.height - side / 2)), l.height - side);
  return { side, left, top, cx: p.x * l.width - left, cy: p.y * l.height - top, r: l.width * PAINT_R };
}

/** The cut-out to send to ComfyUI: enlarged, with the circle to repaint made transparent. */
export async function placeInput(art: Buffer, l: Layout, p: { x: number; y: number }): Promise<Buffer> {
  const c = placeCrop(l, p);
  const k = PLACE_SIZE / c.side;
  const crop = await sharp(art).extract({ left: c.left, top: c.top, width: c.side, height: c.side }).resize(PLACE_SIZE, PLACE_SIZE).ensureAlpha().png().toBuffer();
  return sharp(crop).composite([{ input: circleSvg(PLACE_SIZE, c.cx * k, c.cy * k, c.r * k), blend: "dest-out" }]).png().toBuffer();
}

/** Pastes the painted circle back onto the map with a soft edge; everything outside the circle stays as it was. */
export async function pastePlace(art: Buffer, painted: Buffer, l: Layout, p: { x: number; y: number }): Promise<Buffer> {
  const c = placeCrop(l, p);
  const blur = c.r * 0.12;
  const patch = await sharp(await sharp(painted).resize(c.side, c.side).removeAlpha().ensureAlpha().png().toBuffer())
    .composite([{ input: circleSvg(c.side, c.cx, c.cy, c.r - blur * 2, blur), blend: "dest-in" }]).png().toBuffer();
  return sharp(art).composite([{ input: patch, left: c.left, top: c.top }]).png().toBuffer();
}

export function mapRunner(engine: Engine, library: Library, imaginer: Imaginer) {
  return async (ctx: JobContext): Promise<void> => {
    const r = MapRequest.parse(ctx.job.request);
    const layout: Layout = { width: r.width, height: r.height, areas: r.areas, places: r.places, paths: r.paths };
    const base = await loadWorkflow(engine.config.workflowsDir, "image.json");
    const fragment = await loadWorkflow(engine.config.workflowsDir, "image-reference.json");
    const placeWf = await loadWorkflow(engine.config.workflowsDir, "map-place.json");
    // A concept can be edited while a job waits; a resumed job keeps the prompts it started with.
    const imagined = await imaginedPrompts(ctx, imaginer, "map", r);
    const { fullPrompt, placePrompts } = await ctx.step("prepare", async () => ({
      fullPrompt: buildMapPrompt(engine, r),
      placePrompts: r.places.map((p) => buildPlacePrompt(engine, r, p)),
    }));
    const perVersion = imagined && await ctx.step("prepare imagined", async () => imagined.map((p) => buildMapPrompt(engine, { ...r, prompt: p })));
    const promptOf = (i: number) => perVersion?.[i] ?? fullPrompt;
    const comfyVersions = await engine.comfyVersions();

    await ctx.setState("running", "drawing the guide");
    const guide = await guidePng(layout);
    const guideHash = createHash("sha256").update(guide).digest("hex");
    const uploaded = await engine.comfy.upload(`forge-guide-${guideHash.slice(0, 16)}.png`, guide);

    await engine.useGroup("image");
    for (let i = 0; i < r.count; i++) {
      const seed = r.seed! + i;
      // Each step leaves the map so far in the work folder: painted-0 is the layout pass, painted-k has k places.
      const painted = (k: number) => path.join(ctx.workDir, `${i}-painted-${k}.png`);
      const graph = fill(structuredClone(base.graph), {
        "prompt.text": promptOf(i),
        "noise.noise_seed": seed,
        "sigmas.width": r.width, "sigmas.height": r.height,
        "latent.width": r.width, "latent.height": r.height,
        "save.filename_prefix": `forge/${ctx.job.id}/${i}`,
      });
      addReferences(graph, fragment.graph, [uploaded]);

      const started = await ctx.step(`version ${i + 1} layout`, async (signal) => {
        const t = Date.now();
        await ctx.setState("running", `generating ${i + 1} of ${r.count}`);
        const { promptId, files } = await engine.run(graph, ctx.job.id, signal);
        const out = files[0];
        if (!out) throw new Error("ComfyUI finished but returned no image.");
        await sharp(await engine.take(out, promptId)).resize(r.width, r.height, { fit: "fill" }).png().toFile(painted(0));
        return t;
      });

      const placeRuns: { id: string; seed: number; prompt: string; graph: unknown }[] = [];
      for (const [k, place] of r.places.entries()) {
        placeRuns.push(await ctx.step(`version ${i + 1} place ${place.id}`, async (signal) => {
          await ctx.setState("running", `version ${i + 1} of ${r.count}: painting ${place.id} (${k + 1} of ${r.places.length})`);
          const before = await fs.readFile(painted(k));
          const placeSeed = (seed + 7919 * (k + 1)) % MAX_SEED;
          const name = await engine.comfy.upload(`forge-${ctx.job.id}-${i}-${k}.png`, await placeInput(before, layout, place));
          const g = fill(structuredClone(placeWf.graph), {
            "prompt.text": placePrompts[k], "noise.noise_seed": placeSeed,
            "sigmas.width": PLACE_SIZE, "sigmas.height": PLACE_SIZE,
            "load.image": name, "save.filename_prefix": `forge/${ctx.job.id}/${i}-${k}`,
          });
          const res = await engine.run(g, ctx.job.id, signal);
          const out = res.files[0];
          if (!out) throw new Error(`ComfyUI returned no image while painting ${place.id}.`);
          await fs.writeFile(painted(k + 1), await pastePlace(before, await engine.take(out, res.promptId), layout, place));
          return { id: place.id, seed: placeSeed, prompt: placePrompts[k]!, graph: g as unknown };
        }));
      }

      const label = await ctx.step(`version ${i + 1} save`, async () => {
        await ctx.setState("processing", `finishing ${i + 1} of ${r.count}`);
        const layoutPass = await fs.readFile(painted(0));
        const original = await fs.readFile(painted(r.places.length));
        const { version, dir } = await library.newVersion("map", r.name);
        const written = ["original.png", "final.webp", "guide.png", "overlay.png", "layout.json", "workflow.json"];
        if (placeRuns.length) {
          await fs.writeFile(path.join(dir, "layout-pass.png"), layoutPass);
          await fs.writeFile(path.join(dir, "workflow-places.json"), JSON.stringify(placeRuns, null, 2));
          written.push("layout-pass.png", "workflow-places.json");
        }
        await fs.writeFile(path.join(dir, "original.png"), original);
        await sharp(original).webp({ quality: 90 }).toFile(path.join(dir, "final.webp"));
        await fs.writeFile(path.join(dir, "guide.png"), guide);
        await fs.writeFile(path.join(dir, "overlay.png"), await overlayPng(original, layout));
        await fs.writeFile(path.join(dir, "layout.json"), JSON.stringify({ kind: r.kind, ...layout }, null, 2));
        await fs.writeFile(path.join(dir, "workflow.json"), JSON.stringify(graph, null, 2));

        const record: AssetRecord = {
          name: r.name, type: "map", kind: r.kind, version, status: "new", note: "",
          prompt: promptOf(i), ...(imagined ? { shortPrompt: r.prompt } : {}), seed, size: { width: r.width, height: r.height },
          places: placeRuns.map(({ id, seed, prompt }) => ({ id, seed, prompt })),
          references: [{ id: "guide.png", sha256: guideHash }],
          models: await engine.models(graph),
          workflow: { files: [base, fragment, ...(placeRuns.length ? [placeWf] : [])].map((w) => ({ file: w.file, sha256: w.sha256 })), sent: "workflow.json" },
          comfyui: comfyVersions,
          jobId: ctx.job.id,
          files: [...written, "record.json"],
          createdAt: new Date().toISOString(),
          secondsTaken: Math.round((Date.now() - started) / 100) / 10,
        };
        await library.writeRecord(dir, record);
        return `${r.name}@${version}`;
      });
      await ctx.addVersion(label);
      await ctx.progress(i + 1, `finished ${i + 1} of ${r.count}`);
    }
  };
}
