import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import type { Engine } from "./engine.js";
import { styled } from "./image.js";
import type { JobContext } from "./jobs.js";
import { fill, loadWorkflow } from "./workflows.js";

/** The same subjects, size and seed as the presets' pictures in service/ui, so only the style differs. */
const SAMPLES = [
  { kind: "character", prompt: "a delivery courier carrying a backpack" },
  { kind: "vehicle", prompt: "a small delivery van parked on a street" },
] as const;
const SIDE = 768, SEED = 7, SHOWN = 240;

/** The texts are fixed when the preview is asked for, so an edit while it waits can't mix two styles. */
export interface PreviewRequest { name: string; kind: "preview"; count: number; image: string; figures: string }
export const previewRequest = (id: string, { image, figures }: { image: string; figures: string }): PreviewRequest =>
  ({ name: id, kind: "preview", count: SAMPLES.length, image, figures });

/** Draws both samples and keeps them, side by side, with the concept; nothing goes into the library. */
export function conceptPreviewRunner(engine: Engine) {
  return async (ctx: JobContext): Promise<void> => {
    const r = ctx.job.request as unknown as PreviewRequest;
    const base = await loadWorkflow(engine.config.workflowsDir, "image.json");
    await engine.useGroup("image");
    const file = (i: number) => path.join(ctx.workDir, `${i}.png`);
    for (const [i, s] of SAMPLES.entries()) {
      await ctx.step(`draw ${i + 1}`, async (signal) => {
        await ctx.setState("running", `drawing ${i + 1} of ${SAMPLES.length}`);
        const graph = fill(structuredClone(base.graph), {
          "prompt.text": styled(s.prompt, s.kind, r),
          "noise.noise_seed": SEED,
          "sigmas.width": SIDE, "sigmas.height": SIDE,
          "latent.width": SIDE, "latent.height": SIDE,
          "save.filename_prefix": `forge/${ctx.job.id}/${i}`,
        });
        const { promptId, files } = await engine.run(graph, ctx.job.id, signal);
        if (!files[0]) throw new Error("ComfyUI finished but returned no image.");
        await fs.writeFile(file(i), await engine.take(files[0], promptId));
      });
      await ctx.progress(i + 1, `finished ${i + 1} of ${SAMPLES.length}`);
    }
    await ctx.step("save", async () => {
      const parts = await Promise.all(SAMPLES.map(async (_, i) => ({ input: await sharp(file(i)).resize(SHOWN, SHOWN).png().toBuffer(), left: i * SHOWN, top: 0 })));
      const picture = await sharp({ create: { width: SHOWN * SAMPLES.length, height: SHOWN, channels: 3, background: "white" } }).composite(parts).webp({ quality: 80 }).toBuffer();
      await engine.concepts.setPreview(r.name, picture, r);
    });
    await ctx.setResult({ concept: r.name });
  };
}
