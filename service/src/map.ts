import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { z } from "zod";
import type { Engine } from "./engine.js";
import { MAX_SEED } from "./image.js";
import type { JobContext } from "./jobs.js";
import type { AssetRecord, Library } from "./library.js";
import { Name } from "./names.js";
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
  prompt: z.string().min(3).max(1000).describe("Overall look, e.g. 'aged parchment map of a dark fantasy realm'"),
  width: side.default(1536),
  height: side.default(1024),
  areas: z.array(z.discriminatedUnion("shape", [Ellipse, Polygon])).max(24).default([]),
  places: z.array(Place).max(48).default([]),
  paths: z.array(MapPath).max(24).default([]),
  count: z.number().int().min(1).max(8).default(1),
  seed: z.number().int().min(0).max(MAX_SEED).optional(),
  useHouseStyle: z.boolean().default(true),
}).superRefine((r, ctx) => {
  const ids = [...r.areas, ...r.places, ...r.paths].map((x) => x.id);
  const dup = ids.find((id, i) => ids.indexOf(id) !== i);
  if (dup) ctx.addIssue({ code: "custom", message: `id "${dup}" is used twice`, path: ["areas"] });
  if (!ids.length) ctx.addIssue({ code: "custom", message: "give at least one area, place or path", path: ["places"] });
});
export type MapRequest = z.infer<typeof MapRequest>;
export type Layout = Pick<MapRequest, "width" | "height" | "areas" | "places" | "paths">;

/**
 * Clearly different colours with the names used in the prompt. Areas take the first ones, places the next,
 * so the prompt can say which marker is which. No browns or black: those are the path lines.
 */
const COLOURS: [string, string][] = [
  ["red", "#d33a2c"], ["blue", "#2f63d6"], ["green", "#2f9e44"], ["purple", "#8e44c9"],
  ["orange", "#ef8a17"], ["cyan", "#22c3e6"], ["yellow", "#f2d000"], ["magenta", "#e01fd0"],
  ["white", "#ffffff"], ["lime", "#9be22d"], ["navy", "#1b2a6b"], ["pink", "#ff9ec7"],
  ["grey", "#8a8a8a"], ["maroon", "#7a1030"],
];
const colourOf = (i: number) => COLOURS[i % COLOURS.length]!;
const GUIDE_BG = "#e8dcc0";
const MARKER_HALF = 0.018;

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
  world: "top-down fantasy world map",
  region: "top-down regional map",
  "hunt-path": "top-down trail map of a hunting route",
};

export async function buildMapPrompt(engine: Engine, r: MapRequest): Promise<string> {
  const lines = [
    `Turn this layout sketch into a finished ${KIND_TEXT[r.kind]}: ${r.prompt.trim().replace(/[.\s]+$/, "")}.`,
    "Keep the composition exactly as in the sketch: every coloured shape, square and line stays in the same place with the same size.",
  ];
  r.areas.forEach((a, i) => { const [x, y] = centre(a); lines.push(`The ${colourOf(i)[0]} area ${where(x, y)} becomes ${a.description}.`); });
  r.places.forEach((p, i) => lines.push(`The small ${colourOf(r.areas.length + i)[0]} square ${where(p.x, p.y)} becomes ${p.description}, drawn right on that square.`));
  for (const p of r.paths) {
    const a = p.points[0]!, b = p.points.at(-1)!;
    lines.push(`The dark line from ${where(a[0], a[1]).replace(/^(in|on|at) the /, "the ")} to ${where(b[0], b[1]).replace(/^(in|on|at) the /, "the ")} becomes ${p.description}.`);
  }
  lines.push("The plain background becomes natural terrain that fits the map. No flat sketch colours or squares remain visible.");
  // Maps have their own style file: the image style's rune glow turns into letter-like marks on maps.
  if (r.useHouseStyle) lines.push((await engine.houseStyle()).maps.replace(/[.\s]+$/, "") + ".");
  lines.push("No text, no letters, no labels, no numbers, no legend, no compass, no frame.");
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
  l.places.forEach((p, i) => {
    const cx = px(p.x, w), cy = px(p.y, h);
    const half = w * MARKER_HALF;
    if (mode === "guide") out.push(`<rect x="${(p.x * w - half).toFixed(1)}" y="${(p.y * h - half).toFixed(1)}" width="${(half * 2).toFixed(1)}" height="${(half * 2).toFixed(1)}" fill="${colourOf(l.areas.length + i)[1]}"/>`);
    else {
      // The ring is the 5%-of-width tolerance the game allows for a place.
      out.push(`<circle cx="${cx}" cy="${cy}" r="${(w * 0.05).toFixed(1)}" fill="none" stroke="#000" stroke-width="${lw + 3}" stroke-opacity="0.6"/>`,
        `<circle cx="${cx}" cy="${cy}" r="${(w * 0.05).toFixed(1)}" fill="none" stroke="#ff0" stroke-width="${lw}"/>`,
        `<circle cx="${cx}" cy="${cy}" r="${lw * 1.2}" fill="#ff0" stroke="#000" stroke-width="2"/>`);
    }
  });
  return out.join("");
}

/** Plain picture of the layout: coloured areas, dark lines for paths, a coloured square for each place. */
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

export function mapRunner(engine: Engine, library: Library) {
  return async (ctx: JobContext): Promise<void> => {
    const r = MapRequest.parse(ctx.job.request);
    const layout: Layout = { width: r.width, height: r.height, areas: r.areas, places: r.places, paths: r.paths };
    const fullPrompt = await buildMapPrompt(engine, r);
    const base = await loadWorkflow(engine.config.workflowsDir, "image.json");
    const fragment = await loadWorkflow(engine.config.workflowsDir, "image-reference.json");
    const comfyVersions = await engine.comfyVersions();

    await ctx.setState("running", "drawing the guide");
    const guide = await guidePng(layout);
    const guideHash = createHash("sha256").update(guide).digest("hex");
    const uploaded = await engine.comfy.upload(`forge-guide-${guideHash.slice(0, 16)}.png`, guide);

    await engine.useGroup("image");
    for (let i = 0; i < r.count; i++) {
      const started = Date.now();
      const seed = r.seed! + i;
      await ctx.setState("running", `generating ${i + 1} of ${r.count}`);
      const graph = fill(structuredClone(base.graph), {
        "prompt.text": fullPrompt,
        "noise.noise_seed": seed,
        "sigmas.width": r.width, "sigmas.height": r.height,
        "latent.width": r.width, "latent.height": r.height,
        "save.filename_prefix": `forge/${ctx.job.id}/${i}`,
      });
      addReferences(graph, fragment.graph, [uploaded]);
      const { promptId, files } = await engine.run(graph, ctx.job.id, ctx.signal);
      const out = files[0];
      if (!out) throw new Error("ComfyUI finished but returned no image.");
      const original = await engine.take(out, promptId);

      await ctx.setState("processing", `finishing ${i + 1} of ${r.count}`);
      const { version, dir } = await library.newVersion("map", r.name);
      const written = ["original.png", "final.webp", "guide.png", "overlay.png", "layout.json", "workflow.json"];
      await fs.writeFile(path.join(dir, "original.png"), original);
      await sharp(original).webp({ quality: 90 }).toFile(path.join(dir, "final.webp"));
      await fs.writeFile(path.join(dir, "guide.png"), guide);
      await fs.writeFile(path.join(dir, "overlay.png"), await overlayPng(original, layout));
      await fs.writeFile(path.join(dir, "layout.json"), JSON.stringify({ kind: r.kind, ...layout }, null, 2));
      await fs.writeFile(path.join(dir, "workflow.json"), JSON.stringify(graph, null, 2));

      const record: AssetRecord = {
        name: r.name, type: "map", kind: r.kind, version, status: "new", note: "",
        prompt: fullPrompt, seed, size: { width: r.width, height: r.height },
        references: [{ id: "guide.png", sha256: guideHash }],
        models: await engine.models(graph),
        workflow: { files: [base, fragment].map((w) => ({ file: w.file, sha256: w.sha256 })), sent: "workflow.json" },
        comfyui: comfyVersions,
        jobId: ctx.job.id,
        files: [...written, "record.json"],
        createdAt: new Date().toISOString(),
        secondsTaken: Math.round((Date.now() - started) / 100) / 10,
      };
      await library.writeRecord(dir, record);
      await ctx.addVersion(`${r.name}@${version}`);
      await ctx.progress(i + 1, `finished ${i + 1} of ${r.count}`);
    }
  };
}
