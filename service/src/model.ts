import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { z } from "zod";
import { ComfyJobError } from "./comfy.js";
import { conceptField } from "./concepts.js";
import type { Engine } from "./engine.js";
import { MAX_SEED } from "./image.js";
import { type Imaginer, imagineFields, imaginedPrompts } from "./imagine.js";
import type { JobContext } from "./jobs.js";
import type { AssetRecord, Library, MeshInfo } from "./library.js";
import { clientRefField, Name, ReferenceId } from "./names.js";
import type { References } from "./references.js";
import { fill, loadWorkflow } from "./workflows.js";

export const MODEL_KINDS = ["prop", "vehicle", "building", "character", "creature"] as const;
export const MODEL_WORKFLOWS = { trellis2: "model-trellis2.json", pixal3d: "model-pixal3d.json" } as const;
/** voxels: how finely the shape is worked out; surface: how finely it is closed into one solid; triangles and texture: what is left in the file. */
export const DETAIL = {
  low: { voxels: 1024, surface: 512, triangles: 8_000, texture: 1024 },
  game: { voxels: 1024, surface: 512, triangles: 30_000, texture: 2048 },
  high: { voxels: 1280, surface: 768, triangles: 150_000, texture: 4096 },
  print: { voxels: 1280, surface: 768, triangles: 200_000, texture: 2048 },
} as const;
export const MODEL_TIME = "Typical time: 1.5 min per version for a slim figure, 5 min for a bulky object; with detail high or print up to 10 min.";
/** Bulky shapes need more card memory than slim ones, so a fine setting that doesn't fit steps down to this. */
const SMALLER = { voxels: 1024, surface: 512 };
const PICTURE_SIDE = 1024;
const VIEW_SIDE = 768;

export const ModelRequest = z.object({
  name: Name.describe("Asset name, lower-case with dashes, e.g. iron-anvil"),
  kind: z.enum(MODEL_KINDS),
  prompt: z.string().min(3).max(1000).optional().describe("What to make: one object or figure, its parts, materials and colours. Leave out when giving a picture"),
  picture: ReferenceId.optional().describe("Make the model from this picture instead: a library image such as blacksmith@v001, or an uploaded reference. One whole subject, nothing cut off"),
  avoid: z.string().max(500).optional().describe("Things to leave out of the drawn picture"),
  model: z.enum(["trellis2", "pixal3d"]).default("trellis2").describe("trellis2: TRELLIS.2, which turns the subject to face straight ahead. pixal3d: Pixal3D, closer to the picture's colours, but the model stays turned the way the picture shows it"),
  detail: z.enum(["low", "game", "high", "print"]).default("game")
    .describe("low: 8,000 triangles, 1K textures. game: 30,000 and 2K. high: 150,000 and 4K, and a finer shape. " +
      "print: for a 3D printer, 200,000 triangles, and a prompt is drawn with thick parts and a flat base; get the file with model_print"),
  triangles: z.number().int().min(500).max(500_000).optional().describe("Most triangles in the file, instead of the number that comes with detail"),
  count: z.number().int().min(1).max(4).default(1).describe("Number of versions, each with seed, seed+1, …"),
  seed: z.number().int().min(0).max(MAX_SEED).optional().describe("Omit to let the service choose and record one"),
  useHouseStyle: z.boolean().default(true).describe("Add the 3D style text of the concept"),
  ...conceptField,
  ...imagineFields,
  ...clientRefField,
}).refine((r) => (r.prompt === undefined) !== (r.picture === undefined), { path: ["prompt"], message: "give either a prompt or a picture, not both" })
  .refine((r) => !(r.imagine && r.picture), { path: ["imagine"], message: "works only with a prompt" });
export type ModelRequest = z.infer<typeof ModelRequest>;

const POSE: Partial<Record<(typeof MODEL_KINDS)[number], string>> = {
  character: "Full body from head to feet, standing upright, arms held slightly away from the body, empty hands",
  creature: "The whole body, standing, legs apart",
};

const PRINTABLE = "Sculpted as a solid tabletop miniature for 3D printing: thick sturdy parts, everything connected, nothing thin, hanging or floating, " +
  "standing on a simple flat round base";

/** The 3D models read the picture as an object, so it has to stand alone, whole and evenly lit. */
export function buildPicturePrompt(engine: Engine, r: Pick<ModelRequest, "kind" | "avoid" | "useHouseStyle" | "concept" | "detail">, prompt: string): string {
  return [
    prompt.trim().replace(/[.\s]+$/, ""),
    POSE[r.kind],
    "A single subject, whole and centred with space around it, seen from the front at a slight three-quarter angle from a little above, on a plain light grey background with nothing else",
    r.detail === "print" ? PRINTABLE : undefined,
    r.useHouseStyle ? engine.concepts.get(r.concept).models : undefined,
    r.avoid?.trim() ? `Do not include: ${r.avoid.trim()}` : undefined,
  ].filter(Boolean).join(". ");
}

/** Counts what a GLB holds, from its JSON part; throws when the file is not a GLB with triangles in it. */
export function glbInfo(glb: Buffer): Pick<MeshInfo, "triangles" | "vertices" | "megabytes"> {
  if (glb.length < 20 || glb.toString("latin1", 0, 4) !== "glTF" || glb.toString("latin1", 16, 20) !== "JSON") throw new Error("ComfyUI returned something that is not a GLB file.");
  const doc = JSON.parse(glb.toString("utf8", 20, 20 + glb.readUInt32LE(12))) as {
    accessors?: { count: number }[]; meshes?: { primitives: { indices?: number; attributes: { POSITION: number } }[] }[];
  };
  let triangles = 0, vertices = 0;
  for (const p of (doc.meshes ?? []).flatMap((m) => m.primitives)) {
    const points = doc.accessors?.[p.attributes.POSITION]?.count ?? 0;
    vertices += points;
    triangles += (p.indices === undefined ? points : doc.accessors?.[p.indices]?.count ?? 0) / 3;
  }
  if (!triangles) throw new Error("The model came out empty. Try another seed, or a picture with one clear subject.");
  return { triangles, vertices, megabytes: Math.round(glb.length / 1e5) / 10 };
}

/** The rendered sides next to each other, for the preview. */
async function sideBySide(views: Buffer[]): Promise<Buffer> {
  return sharp({ create: { width: VIEW_SIDE * views.length, height: VIEW_SIDE, channels: 3, background: "#6e7780" } })
    .composite(views.map((input, i) => ({ input, left: i * VIEW_SIDE, top: 0 }))).webp({ quality: 85 }).toBuffer();
}

export function modelRunner(engine: Engine, library: Library, refs: References, imaginer: Imaginer) {
  return async (ctx: JobContext): Promise<void> => {
    const r = ModelRequest.parse(ctx.job.request);
    const seed = r.seed!;
    const size = DETAIL[r.detail];
    const workflow = await loadWorkflow(engine.config.workflowsDir, MODEL_WORKFLOWS[r.model]);
    const comfyVersions = await engine.comfyVersions();
    const at = (i: number, file: string) => path.join(ctx.workDir, `${i}-${file}`);

    let prompts: string[] | undefined, source: { id: string; sha256: string } | undefined;
    const draw = r.prompt !== undefined ? await loadWorkflow(engine.config.workflowsDir, "image.json") : undefined;
    if (draw) {
      const imagined = await imaginedPrompts(ctx, imaginer, "model", { ...r, prompt: r.prompt! });
      prompts = await ctx.step("prepare", async () => Array.from({ length: r.count }, (_, i) => buildPicturePrompt(engine, r, imagined?.[i] ?? r.prompt!)));
      // Every picture first, then every model: the two kinds of model don't fit on the card together.
      await engine.useGroup("image");
      for (let i = 0; i < r.count; i++) {
        await ctx.step(`picture ${i + 1}`, async (signal) => {
          await ctx.setState("running", `drawing the picture ${i + 1} of ${r.count}`);
          const graph = fill(structuredClone(draw.graph), {
            "prompt.text": prompts![i], "noise.noise_seed": seed + i,
            "sigmas.width": PICTURE_SIDE, "sigmas.height": PICTURE_SIDE, "latent.width": PICTURE_SIDE, "latent.height": PICTURE_SIDE,
            "save.filename_prefix": `forge/${ctx.job.id}/${i}-picture`,
          });
          const { promptId, files } = await engine.run(graph, ctx.job.id, signal);
          if (!files[0]) throw new Error("ComfyUI finished but returned no image.");
          await fs.writeFile(at(i, "picture.png"), await engine.take(files[0], promptId));
          await fs.writeFile(at(i, "workflow-picture.json"), JSON.stringify(graph, null, 2));
        });
      }
    } else {
      const picture = await refs.load(r.picture!);
      source = { id: picture.id, sha256: picture.sha256 };
      for (let i = 0; i < r.count; i++) await sharp(picture.data).png().toFile(at(i, "picture.png"));
    }

    await engine.useGroup("model");
    for (let i = 0; i < r.count; i++) {
      const label = await ctx.step(`version ${i + 1}`, async (signal) => {
        const started = Date.now();
        await ctx.setState("running", `building the 3D model ${i + 1} of ${r.count}`);
        const picture = await fs.readFile(at(i, "picture.png"));
        const prefix = `forge/${ctx.job.id}/${i}`;
        const graph = fill(structuredClone(workflow.graph), {
          "load.image": await engine.comfy.upload(`forge-${ctx.job.id}-${i}.png`, picture),
          "structure.seed": seed + i, "rough.seed": seed + i, "fine.seed": seed + i, "colour.seed": seed + i,
          "fine_stage.target_resolution": size.voxels, "remesh.resolution": size.surface,
          "decimate.target_face_count": r.triangles ?? size.triangles,
          "unwrap.resolution": size.texture, "bake.texture_size": size.texture, "normals.resolution": size.texture,
          "save.filename_prefix": `${prefix}-model`, "views.filename_prefix": `${prefix}-view`,
        });
        const { promptId, files } = await engine.run(graph, ctx.job.id, signal).catch(async (e: unknown) => {
          if (!(e instanceof ComfyJobError && e.outOfMemory)) throw e;
          if (size.voxels <= SMALLER.voxels) throw new Error("This shape needs more memory than the graphics card has. Try detail low, or a simpler or slimmer subject.");
          await ctx.setState("running", `building the 3D model ${i + 1} of ${r.count} again, less finely: it didn't fit on the card`);
          fill(graph, { "fine_stage.target_resolution": SMALLER.voxels, "remesh.resolution": SMALLER.surface });
          return engine.run(graph, ctx.job.id, signal);
        });
        const glbFile = files.find((f) => f.filename.endsWith(".glb"));
        const viewFiles = files.filter((f) => f.filename.endsWith(".png")).sort((a, b) => a.filename.localeCompare(b.filename));
        if (!glbFile || !viewFiles.length) throw new Error("ComfyUI finished but returned no 3D model.");
        await ctx.setState("processing", `saving ${i + 1} of ${r.count}`);
        const glb = await engine.take(glbFile, promptId);
        const views: Buffer[] = [];
        for (const f of viewFiles) views.push(await engine.take(f, promptId));
        const mesh: MeshInfo = { ...glbInfo(glb), textureSize: size.texture };

        const { version, dir } = await library.newVersion("model", r.name);
        const written = ["model.glb", "views.webp", "preview.webp", "picture.png", "workflow.json"];
        await fs.writeFile(path.join(dir, "model.glb"), glb);
        await fs.writeFile(path.join(dir, "views.webp"), await sideBySide(views));
        await sharp(views[0]).webp({ quality: 85 }).toFile(path.join(dir, "preview.webp"));
        await fs.writeFile(path.join(dir, "picture.png"), picture);
        await fs.writeFile(path.join(dir, "workflow.json"), JSON.stringify(graph, null, 2));
        const models = await engine.models(graph);
        if (draw) {
          await fs.copyFile(at(i, "workflow-picture.json"), path.join(dir, "workflow-picture.json"));
          written.push("workflow-picture.json");
          models.push(...await engine.models(draw.graph));
        }
        const record: AssetRecord = {
          name: r.name, type: "model", kind: r.kind, version, status: "new", note: "",
          prompt: prompts?.[i] ?? `Made from the picture ${source!.id}`, ...(r.imagine ? { shortPrompt: r.prompt } : {}), avoid: r.avoid, seed: seed + i,
          mesh, references: source ? [source] : [], models,
          workflow: { files: [workflow, ...(draw ? [draw] : [])].map((w) => ({ file: w.file, sha256: w.sha256 })), sent: "workflow.json" },
          comfyui: comfyVersions, jobId: ctx.job.id, files: [...written, "record.json"],
          createdAt: new Date().toISOString(), secondsTaken: Math.round((Date.now() - started) / 100) / 10,
        };
        await library.writeRecord(dir, record);
        return `${r.name}@${version}`;
      });
      await ctx.addVersion(label);
      await ctx.progress(i + 1, `finished ${i + 1} of ${r.count}`);
    }
  };
}
