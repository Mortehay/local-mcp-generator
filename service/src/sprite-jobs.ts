import { randomInt } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { Engine } from "./engine.js";
import { cleanAlpha } from "./image.js";
import type { JobContext } from "./jobs.js";
import type { Llm } from "./llm.js";
import { ACTION_TEXT, clipPrompt, FRONT_PROMPT, viewPrompt } from "./sprite-actions.js";
import { Motion, standScale, startPicture } from "./sprite-frames.js";
import { approved, pickFrames, SpriteAnimate, SpriteRefused, type Sprites, SpriteViews } from "./sprites.js";
import { fill, type Graph, loadWorkflow, modelFiles } from "./workflows.js";

const SEEDS = 2 ** 48;
/** Above this the restart of a loop is visible as a jump, and the clip is made once more. */
const ROUGH_SEAM = 1;

export const VIEW_WORKFLOW = "sprite-view.json";
export const CLIP_WORKFLOW = "sprite-clip.json";

const SpriteJob = z.union([
  z.object({ part: z.literal("views") }).and(SpriteViews),
  z.object({ part: z.literal("animate") }).and(SpriteAnimate),
]);

/** Model files a workflow needs that are not on the disk. */
export async function missingModels(engine: Engine, workflow: string): Promise<string[]> {
  const { graph } = await loadWorkflow(engine.config.workflowsDir, workflow);
  const found = await Promise.all(modelFiles(graph).map(async (f) => [f, await fs.access(path.join(engine.config.modelsDir, f)).then(() => true, () => false)] as const));
  return found.filter(([, ok]) => !ok).map(([f]) => f);
}

/** `another` says whether the next job is a sprite too; if not, the big models are unloaded, as they fill most of the memory. */
export function spriteRunner(engine: Engine, sprites: Sprites, llm: Llm, another: () => boolean) {
  return async (ctx: JobContext): Promise<void> => {
    const r = SpriteJob.parse(ctx.job.request);
    await llm.unload();
    try {
      if (r.part === "views") await makeViews(ctx, engine, sprites, r);
      else await makeClips(ctx, engine, sprites, r);
    } finally {
      if (!another()) await engine.unload().catch(() => undefined);
    }
  };
}

async function makeViews(ctx: JobContext, engine: Engine, sprites: Sprites, r: SpriteViews): Promise<void> {
  const base = await loadWorkflow(engine.config.workflowsDir, VIEW_WORKFLOW);
  await ctx.setState("running", "checking the model files (a few minutes the first time)");
  const models = await engine.models(base.graph);
  await engine.useGroup("turn");
  const made: string[] = [];

  /** Turns `from`; leaves the picture on its background and the cutout in the work folder. */
  const turn = async (key: string, from: string, prompt: string, seed: number, signal: AbortSignal) => {
    const image = await engine.comfy.upload(`forge-${ctx.job.id}-${key}.png`, await fs.readFile(from));
    const prefix = `forge/${ctx.job.id}/${key}`;
    const graph = fill(structuredClone(base.graph), {
      "load.image": image, "prompt.prompt": prompt, "sampler.seed": seed,
      "save.filename_prefix": `${prefix}-view`, "cut.filename_prefix": `${prefix}-cut`,
    });
    const { promptId, files } = await engine.run(graph, ctx.job.id, signal);
    const pictures: { view?: Buffer; cut?: Buffer } = {};
    for (const f of files) pictures[f.filename.includes(`${key}-cut`) ? "cut" : "view"] = await engine.take(f, promptId);
    if (!pictures.view || !pictures.cut) throw new Error("ComfyUI finished but didn't return both pictures.");
    return { view: pictures.view, cut: await cleanAlpha(pictures.cut) };
  };

  const front = await ctx.step("front", async (signal) => {
    const set = await sprites.get(r.name);
    if (set.fronts.length && !r.redoFront) return set.fronts.at(-1)!.version;
    await ctx.setState("running", "drawing the straight front view");
    const p = await turn("front", sprites.path(r.name, "source.png"), FRONT_PROMPT, r.seed!, signal);
    return sprites.addFront(r.name, p.view, p.cut, await standScale(p.cut), r.seed!);
  });

  let n = 0;
  for (const direction of r.directions) {
    for (let i = 0; i < r.count; i++) {
      const seed = r.seed! + i;
      const version = await ctx.step(`view ${direction} ${i + 1}`, async (signal) => {
        await ctx.setState("running", `drawing ${direction}, ${i + 1} of ${r.count}`);
        const prompt = [viewPrompt(direction), r.detail?.trim()].filter(Boolean).join(" ");
        const p = await turn(`${direction}-${i}`, sprites.path(r.name, "front", `${front}.png`), prompt, seed, signal);
        return sprites.addView(r.name, direction, p.cut, { prompt, detail: r.detail, seed, models, jobId: ctx.job.id, front });
      });
      made.push(`view ${direction} ${version}`);
      await ctx.setResult({ sprite: r.name, made: [...made] });
      await ctx.progress(++n, `drew ${direction} ${version}`);
    }
  }
}

async function makeClips(ctx: JobContext, engine: Engine, sprites: Sprites, r: SpriteAnimate): Promise<void> {
  const base = await loadWorkflow(engine.config.workflowsDir, CLIP_WORKFLOW);
  await ctx.setState("running", "checking the model files (a few minutes the first time)");
  const models = await engine.models(base.graph);
  await engine.useGroup("animate");
  const made: string[] = [];

  const generate = async (graph: Graph, signal: AbortSignal): Promise<Buffer[]> => {
    const { promptId, files } = await engine.run(graph, ctx.job.id, signal);
    const clip: Buffer[] = [];
    for (const f of [...files].sort((a, b) => a.filename.localeCompare(b.filename))) clip.push(await engine.take(f, promptId));
    if (clip.length < 16) throw new Error("ComfyUI finished but returned too few frames.");
    return clip;
  };

  let n = 0;
  for (const direction of r.directions) {
    for (let i = 0; i < r.count; i++) {
      const version = await ctx.step(`clip ${direction} ${i + 1}`, async (signal) => {
        const label = `${ACTION_TEXT[r.action].title.toLowerCase()} ${direction}, ${i + 1} of ${r.count}`;
        const set = await sprites.get(r.name);
        const view = approved(set.views[direction]);
        if (!view || !set.scale) throw new SpriteRefused(`The ${direction} view of ${r.name} is no longer approved.`);
        const start = await startPicture(await fs.readFile(sprites.path(r.name, "views", direction, `${view.version}.png`)), set.scale);
        const image = await engine.comfy.upload(`forge-${ctx.job.id}-${direction}.png`, start);
        const prompt = clipPrompt(set.description, r.action, direction, r.detail);
        const attempt = async (seed: number) => {
          const clip = await generate(fill(structuredClone(base.graph), {
            "load.image": image, "prompt.text": prompt, "s1.noise_seed": seed, "save.filename_prefix": `forge/${ctx.job.id}/${direction}-${i}-${seed}`,
          }), signal);
          return { clip, seed, pick: pickFrames(await Motion.of(clip), r.action, r.frames) };
        };
        await ctx.setState("running", `animating ${label}`);
        let best = await attempt(r.seed! + i);
        if ((best.pick.seam ?? 0) > ROUGH_SEAM) {
          await ctx.setState("running", `animating ${label}, again for a smoother loop`);
          const second = await attempt(randomInt(0, SEEDS - 1));
          if (second.pick.seam! < best.pick.seam!) best = second;
        }
        await ctx.setState("processing", `cutting ${label} into frames`);
        const clip = await Promise.all(best.clip.map(cleanAlpha));
        return sprites.addCell(r.name, r.action, direction, clip, best.pick, { prompt, detail: r.detail, seed: best.seed, models, jobId: ctx.job.id, view: view.version });
      });
      made.push(`${r.action} ${direction} ${version}`);
      await ctx.setResult({ sprite: r.name, made: [...made] });
      await ctx.progress(++n, `made ${r.action} ${direction} ${version}`);
    }
  }
}
