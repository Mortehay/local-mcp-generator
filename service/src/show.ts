import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { z } from "zod";
import { ffmpeg } from "./audio.js";
import type { JobContext } from "./jobs.js";
import { type AssetRecord, type Library, NotFound, type SpeechPart } from "./library.js";
import { chosen } from "./mix.js";
import { clientRefField, Name } from "./names.js";

const AssetId = z.string().max(70).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*@v\d{3}$/, "use a version like forge-gate@v001");
export const MOVES = ["in", "out", "left", "right", "still"] as const;
type Move = (typeof MOVES)[number];
const SIZES = { wide: { width: 1920, height: 1080 }, square: { width: 1080, height: 1080 }, tall: { width: 1080, height: 1920 } };

export const ShowRequest = z.object({
  name: Name.describe("Asset name of the show, e.g. chapter-one-show"),
  audio: AssetId.describe("The mix or speech version that is heard, e.g. chapter-one-mix@v001"),
  pictures: z.array(z.object({
    from: AssetId.describe("A picture or map version from the library"),
    paragraph: z.number().int().min(1).optional().describe("Show it from the start of this paragraph of the text, counted from 1. Without it, from the start of the show"),
    offset: z.number().min(-30).max(600).default(0).describe("Seconds later than that, or earlier when below 0"),
    move: z.enum(["auto", ...MOVES]).default("auto").describe("How the camera moves: in or out zooms, left or right slides, still doesn't move, auto changes from picture to picture"),
  })).min(1).max(60).describe("Up to 60 pictures. Each stays until the next one; those at paragraphs the mix leaves out are skipped; the earliest is there from the start. The same picture may be used more than once"),
  shape: z.enum(["wide", "square", "tall"]).default("wide").describe("wide 1920x1080, square 1080x1080, tall 1080x1920. Pictures of about this shape fill it; others are shown whole over a blurred copy"),
  fade: z.number().min(0).max(5).default(1.5).describe("Seconds one picture takes to melt into the next"),
  ...clientRefField,
});
export type ShowRequest = z.infer<typeof ShowRequest>;

/** What is on screen and when, in seconds. */
export interface Scene { picture: string; paragraph?: number; move: Move; start: number; seconds: number }

const FPS = 25, INSET = 0.1;
const frame = (s: number) => Math.round(s * FPS);

/** Works out when each picture is shown, and refuses what can't be. */
export async function planShow(library: Library, r: Omit<ShowRequest, "clientRef">) {
  const load = async (id: string, types: string[]) => {
    const [name, version] = id.split("@") as [string, string];
    const found = await library.record(name, version);
    if (!types.includes(found.record.type)) throw new NotFound(`${id} is ${found.record.type}, and ${types.join(" or ")} is needed here.`);
    return found;
  };
  const audio = await load(r.audio, ["mix", "speech"]);
  const speech = audio.record.mix ? (await load(audio.record.mix.speech, ["speech"])).record : audio.record;
  const lead = audio.record.mix?.leadIn ?? 0, total = audio.record.seconds!;
  const used = chosen(speech, audio.record.mix?.paragraphs);
  const parts: SpeechPart[] = used.parts.map((p) => ({ ...p, start: p.start + lead }));
  const starts = new Map<number, number>();
  for (const p of parts) if (!starts.has(p.paragraph)) starts.set(p.paragraph, p.start);

  const outside = r.pictures.find((p) => (p.paragraph ?? 0) > used.count);
  if (outside) throw new NotFound(`${r.audio} has ${used.count} paragraph${used.count === 1 ? "" : "s"}, so there is no paragraph ${outside.paragraph}.`);
  const shown = r.pictures.filter((p) => !p.paragraph || starts.has(p.paragraph));
  if (!shown.length) throw new NotFound(`${r.audio} speaks paragraphs ${[...starts.keys()].join(", ")}, and no picture is at one of them.`);
  const placed = await Promise.all(shown.map(async (p) => {
    const { record, dir } = await load(p.from, ["image", "map"]);
    return { ...p, record, file: path.join(dir, "original.png"), at: Math.max(0, (p.paragraph ? starts.get(p.paragraph)! : 0) + p.offset) };
  }));
  placed.sort((a, b) => a.at - b.at);
  placed[0]!.at = 0;
  for (const [i, p] of placed.entries()) {
    const next = placed[i + 1]?.at ?? total;
    if (next - p.at < 1) throw new NotFound(i + 1 < placed.length
      ? `${p.from} and ${placed[i + 1]!.from} start less than a second apart. Move one with paragraph or offset.`
      : `${p.from} would start at ${p.at.toFixed(1)} s, and the sound ends at ${total.toFixed(1)} s.`);
  }
  const auto: Move[] = ["in", "left", "out", "right"];
  const scenes: Scene[] = placed.map((p, i) => ({
    picture: p.from, paragraph: p.paragraph, move: p.move === "auto" ? auto[i % auto.length]! : p.move,
    start: frame(p.at) / FPS, seconds: (frame(placed[i + 1]?.at ?? total) - frame(p.at)) / FPS,
  }));
  return { audio, speech, parts, scenes, files: placed.map((p) => p.file), records: placed.map((p) => p.record), total };
}

/** Subtitles in short lines. A line's time is its share of the characters said in that piece. */
export function captions(parts: SpeechPart[]): string {
  const time = (s: number) => new Date(Math.round(s * 1000)).toISOString().slice(11, 23);
  const cues = parts.flatMap((p) => {
    const lines: string[] = [];
    for (const sentence of p.text.replace(/\s+/g, " ").match(/[^.!?]+[.!?]*["'”’)]*\s*|[.!?]+/g) ?? [p.text]) {
      let line = "";
      for (const word of sentence.trim().split(" ")) {
        // A comma past the middle is a better place to break than the last word that fits.
        if (line && (line.length + word.length > 78 || (line.length > 45 && /[,;:]$/.test(line)))) { lines.push(line); line = ""; }
        line += (line ? " " : "") + word;
      }
      if (line) lines.push(line);
    }
    const all = lines.reduce((n, l) => n + l.length, 0);
    let at = p.start;
    return lines.map((l) => { const from = at; at += (p.seconds * l.length) / all; return `${time(from)} --> ${time(at)}\n${l.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}`; });
  });
  return `WEBVTT\n\n${cues.join("\n\n")}\n`;
}

/** Fills the frame. A picture of quite another shape is shown whole, over a blurred copy of itself, so no heads are cut off. */
async function framed(file: string, size: { width: number; height: number }): Promise<Buffer> {
  const picture = await sharp(file).flatten({ background: "#000" }).png({ compressionLevel: 1 }).toBuffer({ resolveWithObject: true });
  const shape = picture.info.width / picture.info.height, wanted = size.width / size.height;
  const filled = sharp(picture.data).resize(size.width, size.height, { fit: "cover", kernel: "lanczos3" });
  if (Math.min(shape / wanted, wanted / shape) > 0.8) return filled.png({ compressionLevel: 1 }).toBuffer();
  const whole = await sharp(picture.data).resize(size.width, size.height, { fit: "inside", kernel: "lanczos3" }).png({ compressionLevel: 1 }).toBuffer();
  return filled.blur(40).modulate({ brightness: 0.5 }).composite([{ input: whole }]).png({ compressionLevel: 1 }).toBuffer();
}

/** One picture, moving slowly. `perspective` places the frame between pixels; ffmpeg's own zoom filter shakes. */
function camera(move: Move, frames: number, from = 0): string {
  const t = `min(1,(on+${from})/${frames})`;
  // Short scenes move less, so the speed stays gentle.
  const inset = Math.min(INSET, (frames / FPS) * 0.012);
  const zoom = { in: `${inset}*${t}`, out: `${inset}*(1-${t})`, left: `${inset}`, right: `${inset}`, still: "0" }[move];
  const slide = { left: `${inset}*(1-2*${t})`, right: `${inset}*(2*${t}-1)` }[move as "left" | "right"] ?? "0";
  const x = (side: string) => `W*((${side === "l" ? "" : "1-"}(${zoom})/2)+(${slide})/2)`, y = (side: string) => `H*(${side === "t" ? "" : "1-"}(${zoom})/2)`;
  const corners = [["l", "t"], ["r", "t"], ["l", "b"], ["r", "b"]].map(([h, v], i) => `x${i}='${x(h!)}':y${i}='${y(v!)}'`).join(":");
  return `perspective=${corners}:interpolation=cubic:sense=source:eval=frame`;
}

/** Draws the show scene by scene, so its length doesn't matter for memory. Uses the processor only. */
export function showRunner(library: Library) {
  return async (ctx: JobContext): Promise<void> => {
    const r = ShowRequest.parse(ctx.job.request);
    const label = await ctx.step("show", async (signal) => {
      const started = Date.now();
      const plan = await planShow(library, r), { scenes } = plan, size = SIZES[r.shape];
      const lengths = scenes.map((s) => frame(s.seconds)), work = (f: string) => path.join(ctx.workDir, f);
      // A scene also moves on while the next one melts in over it.
      const melts = scenes.map((_, i) => (i ? Math.min(frame(r.fade), lengths[i]! >> 1) : 0));
      const moving = scenes.map((_, i) => lengths[i]! + (melts[i + 1] ?? 0));
      await ctx.progress(0, `preparing ${scenes.length} picture${scenes.length === 1 ? "" : "s"}`);
      for (const [i, file] of plan.files.entries()) {
        await sharp(await framed(file, size)).png({ compressionLevel: 1 }).toFile(work(`${i}.png`));
      }
      for (const [i, scene] of scenes.entries()) {
        await ctx.progress(i, `drawing picture ${i + 1} of ${scenes.length}`);
        const input = (n: number, from: number, count: number, out: string) =>
          `loop=loop=-1:size=1:start=0,setpts=N/${FPS}/TB,trim=end_frame=${count},scale=out_color_matrix=bt709:out_range=tv,format=yuv444p,${camera(scenes[n]!.move, moving[n]!, from)},setsar=1[${out}]`;
        const melt = melts[i]!, n = lengths[i]!;
        const graph = [`[0:v]${input(i, 0, n, "now")}`];
        if (melt) graph.push(`[1:v]${input(i - 1, lengths[i - 1]!, melt, "old")}`, `[old][now]xfade=transition=fade:duration=${melt / FPS}:offset=0[both]`);
        const ends = [i === 0 ? `fade=in:0:${Math.min(FPS, n >> 1)}` : "", i === scenes.length - 1 ? `fade=out:${n - Math.min(2 * FPS, n >> 1)}:${Math.min(2 * FPS, n >> 1)}` : ""].filter(Boolean);
        graph.push(`[${melt ? "both" : "now"}]${[...ends, "format=yuv420p"].join(",")}[out]`);
        const picture = (k: number) => ["-framerate", String(FPS), "-i", work(`${k}.png`)];
        await ffmpeg([...picture(i), ...(melt ? picture(i - 1) : []), "-filter_complex", graph.join(";"), "-map", "[out]", "-frames:v", String(n), "-r", String(FPS),
          "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
          "-f", "matroska", "-y", work(`${i}.mkv`)], undefined, signal);
      }

      await ctx.setState("processing", "putting picture and sound together");
      await fs.writeFile(work("list.txt"), scenes.map((_, i) => `file '${i}.mkv'\n`).join(""));
      const vtt = captions(plan.parts);
      await fs.writeFile(work("captions.vtt"), vtt);
      await ffmpeg(["-f", "concat", "-i", work("list.txt"), "-i", path.join(plan.audio.dir, "final.m4a"), "-i", work("captions.vtt"), "-map", "0:v", "-map", "1:a", "-map", "2:s",
        "-c:v", "copy", "-c:a", "copy", "-c:s", "mov_text", "-metadata:s:s:0", "language=eng", "-movflags", "+faststart", "-f", "mp4", "-y", work("final.mp4")], undefined, signal);

      const { version, dir } = await library.newVersion("show", r.name);
      await fs.copyFile(work("final.mp4"), path.join(dir, "final.mp4"));
      await fs.writeFile(path.join(dir, "captions.vtt"), vtt);
      await sharp(work("0.png")).resize(1280, 1280, { fit: "inside" }).webp({ quality: 85 }).toFile(path.join(dir, "poster.webp"));
      const { name: _n, clientRef: _c, ...settings } = r;
      const record: AssetRecord = {
        name: r.name, type: "show", kind: "story", version, status: "new", note: "",
        prompt: plan.audio.record.prompt, seed: plan.speech.seed, seconds: plan.total, size, show: settings, scenes,
        references: [], models: [...new Map([plan.audio.record, ...plan.records].flatMap((a) => a.models).map((m) => [m.file, m])).values()],
        workflow: { files: [], sent: "" }, comfyui: {}, jobId: ctx.job.id,
        files: ["final.mp4", "captions.vtt", "poster.webp", "record.json"],
        createdAt: new Date().toISOString(), secondsTaken: Math.round((Date.now() - started) / 100) / 10,
      };
      await library.writeRecord(dir, record);
      return `${r.name}@${version}`;
    });
    await ctx.addVersion(label);
    await ctx.progress(ctx.job.progress.total, "finished");
  };
}
