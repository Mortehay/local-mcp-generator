import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  type Loudness, type Pcm, crossfadeLoop, decode, encodeAac, encodeOpus, fade, frames, gain, limit, measure, peakDb, repeat,
  seconds, slice, trimSilence, waveformPng,
} from "./audio.js";
import { conceptField } from "./concepts.js";
import type { Engine } from "./engine.js";
import { type Imaginer, imagineFields, imaginedPrompts } from "./imagine.js";
import { MAX_SEED } from "./image.js";
import type { JobContext } from "./jobs.js";
import type { AssetRecord, Library } from "./library.js";
import { clientRefField, Name } from "./names.js";
import { fill, loadWorkflow } from "./workflows.js";

export const KEYS = [
  "C major", "C# major", "Db major", "D major", "D# major", "Eb major", "E major", "F major", "F# major", "Gb major",
  "G major", "G# major", "Ab major", "A major", "A# major", "Bb major", "B major", "C minor", "C# minor", "Db minor",
  "D minor", "D# minor", "Eb minor", "E minor", "F minor", "F# minor", "Gb minor", "G minor", "G# minor", "Ab minor",
  "A minor", "A# minor", "Bb minor", "B minor",
] as const;

export const SoundRequest = z.object({
  name: Name.describe("Asset name, lower-case with dashes, e.g. wrench-hit"),
  prompt: z.string().min(3).max(1000).describe("What the sound is, e.g. 'heavy steel wrench striking a hollow brass shell'"),
  seconds: z.number().min(0.2).max(30).describe("Length in seconds, 0.2-30. Silence is trimmed, so one-shots may end a little earlier."),
  count: z.number().int().min(1).max(8).default(1),
  seed: z.number().int().min(0).max(MAX_SEED).optional(),
  loop: z.boolean().default(false).describe("Make a seamless loop (ambience, engine hum). Also saves loop-test.webm that plays it three times."),
  ...conceptField,
  ...imagineFields,
  ...clientRefField,
});
export type SoundRequest = z.infer<typeof SoundRequest>;

export const MusicRequest = z.object({
  name: Name.describe("Asset name, e.g. forge-theme"),
  prompt: z.string().min(3).max(1000).describe("Style, instruments and mood. Always instrumental: singing is turned off."),
  seconds: z.number().min(10).max(240),
  bpm: z.number().int().min(40).max(200).optional().describe("Tempo. Loops are cut to whole bars when given. Default 90."),
  key: z.enum(KEYS).optional().describe("Default A minor"),
  count: z.number().int().min(1).max(4).default(1),
  seed: z.number().int().min(0).max(MAX_SEED).optional(),
  loop: z.boolean().default(false).describe("Make a seamless loop. Also saves loop-test.webm that plays it three times."),
  ...conceptField,
  ...imagineFields,
  ...clientRefField,
});
export type MusicRequest = z.infer<typeof MusicRequest>;

const RATE = 48_000;
const SFX = { channels: 1, opusKbps: 64, aacKbps: 96 };
const MUSIC = { channels: 2, opusKbps: 96, aacKbps: 128, lufs: -16, ceilingDb: -1 };

export function musicTags(prompt: string): string {
  const p = prompt.trim().replace(/[.\s]+$/, "");
  return /\binstrumental\b/i.test(p) ? p : `${p}, instrumental`;
}

/** Seconds to ask the model for: extra room for silence trimming and the loop crossfade. */
export function soundGenerateSeconds(r: SoundRequest): number {
  const extra = r.loop ? Math.min(1, r.seconds * 0.25) + 0.5 : 0.3;
  return Math.max(1, Math.round((r.seconds + extra) * 100) / 100);
}
export function musicGenerateSeconds(r: MusicRequest): number {
  return Math.round(r.seconds + (r.loop ? 12 : 4));
}

export function finishSound(original: Pcm, r: SoundRequest): { pcm: Pcm; note?: string } {
  let p = trimSilence(original, -50, 3);
  const want = Math.round(r.seconds * RATE);
  if (r.loop) {
    const xf = Math.round(Math.min(1, r.seconds * 0.25) * RATE);
    const loopFrames = Math.min(want, frames(p) - xf);
    if (loopFrames < RATE * 0.2) throw new Error("The generated sound is too short to loop. Try a longer length or another seed.");
    p = crossfadeLoop(p, loopFrames, xf);
  } else {
    if (frames(p) > want) p = fade(slice(p, 0, want), 0, 20);
    p = fade(p, 2, 0);
  }
  return { pcm: gain(p, -1 - peakDb(p)) };
}

export async function finishMusic(original: Pcm, r: MusicRequest, bpm: number): Promise<{ pcm: Pcm; note?: string }> {
  let p = trimSilence(original, -45, 10);
  const avail = seconds(p);
  let note: string | undefined;
  if (r.loop) {
    const bar = (60 / bpm) * 4;
    const xf = Math.min(2, bar);
    let loopSec = Math.min(r.seconds, avail - xf);
    const bars = Math.floor(loopSec / bar);
    if (bars >= 2) loopSec = bars * bar;
    if (loopSec < 8) throw new Error(`The model produced only ${avail.toFixed(1)} s of music, too short to loop. Try another seed.`);
    if (loopSec < r.seconds - bar) note = `Loop is ${loopSec.toFixed(1)} s (${bars} bars), shorter than the ${r.seconds} s asked: the model ended early.`;
    p = crossfadeLoop(p, Math.round(loopSec * RATE), Math.round(xf * RATE));
  } else {
    if (avail > r.seconds) p = fade(slice(p, 0, Math.round(r.seconds * RATE)), 0, 1500);
    else if (avail < r.seconds - 2) note = `Track is ${avail.toFixed(1)} s, shorter than the ${r.seconds} s asked: the model ended early.`;
    p = fade(p, 5, 0);
  }
  return { pcm: await toLoudness(p, MUSIC.lufs, MUSIC.ceilingDb, r.loop), note };
}

/** Sets the loudness, then holds back the peaks that go over the ceiling. Too short to measure: only the peak is set. */
export async function toLoudness(input: Pcm, lufs: number, ceilingDb: number, loop = false): Promise<Pcm> {
  const m = await measure(input);
  if (!Number.isFinite(m.lufs) || m.lufs <= -70) return gain(input, ceilingDb - peakDb(input));
  const p = gain(input, lufs - m.lufs);
  return (await measure(p)).truePeakDb > ceilingDb ? limit(p, ceilingDb - 0.8, loop) : p;
}

const TRUE_PEAK_CEILING = -1;

/** Encodes, then lowers the level and re-encodes while the codec's own overshoot pushes the true peak above -1 dBTP. */
export async function encodeWithin(pcm: Pcm, file: string, encode: (p: Pcm, f: string) => Promise<void>): Promise<Loudness> {
  let p = pcm;
  for (let attempt = 0; ; attempt++) {
    await encode(p, file);
    const m = await measure(await fs.readFile(file));
    if (!(m.truePeakDb > TRUE_PEAK_CEILING) || attempt === 3) return m;
    p = gain(p, TRUE_PEAK_CEILING - 0.2 - m.truePeakDb);
  }
}

type Kind = "sound" | "music";

function audioRunner(kind: Kind, engine: Engine, library: Library, imaginer: Imaginer) {
  const workflowFile = kind === "sound" ? "sound.json" : "music.json";
  return async (ctx: JobContext): Promise<void> => {
    const r = kind === "sound" ? SoundRequest.parse(ctx.job.request) : MusicRequest.parse(ctx.job.request);
    const wf = await loadWorkflow(engine.config.workflowsDir, workflowFile);
    const comfyVersions = await engine.comfyVersions();
    const bpm = kind === "music" ? (r as MusicRequest).bpm ?? 90 : undefined;
    const key = kind === "music" ? (r as MusicRequest).key ?? "A minor" : undefined;
    const imagined = await imaginedPrompts(ctx, imaginer, kind, r);
    const promptOf = (i: number) => {
      const p = imagined?.[i] ?? r.prompt;
      return kind === "music" ? musicTags(p) : p.trim();
    };
    const genSeconds = kind === "sound" ? soundGenerateSeconds(r as SoundRequest) : musicGenerateSeconds(r as MusicRequest);
    await engine.useGroup(kind);

    for (let i = 0; i < r.count; i++) {
      const label = await ctx.step(`version ${i + 1}`, async (signal) => {
        const started = Date.now();
        const seed = r.seed! + i;
        await ctx.setState("running", `generating ${i + 1} of ${r.count}`);
        const prompt = promptOf(i);
        const values: Record<string, unknown> = kind === "sound"
          ? { "prompt.text": prompt, "latent.seconds": genSeconds, "sample.seed": seed, "save.filename_prefix": `forge/${ctx.job.id}/${i}` }
          : { "prompt.tags": prompt, "prompt.seed": seed, "prompt.bpm": bpm, "prompt.duration": genSeconds, "prompt.keyscale": key,
              "latent.seconds": genSeconds, "sample.seed": seed, "save.filename_prefix": `forge/${ctx.job.id}/${i}` };
        const graph = fill(structuredClone(wf.graph), values);
        const { promptId, files } = await engine.run(graph, ctx.job.id, signal);
        const out = files[0];
        if (!out) throw new Error("ComfyUI finished but returned no audio.");
        const original = await engine.take(out, promptId);

        await ctx.setState("processing", `finishing ${i + 1} of ${r.count}`);
        const decoded = await decode(original, RATE, kind === "sound" ? SFX.channels : MUSIC.channels);
        const { pcm, note } = kind === "sound" ? finishSound(decoded, r as SoundRequest) : await finishMusic(decoded, r as MusicRequest, bpm!);
        const enc = kind === "sound" ? SFX : MUSIC;

        const { version, dir } = await library.newVersion(kind, r.name);
        const written = ["original.flac", "final.webm", "final.m4a", "waveform.png", "workflow.json"];
        await fs.writeFile(path.join(dir, "original.flac"), original);
        const final = await encodeWithin(pcm, path.join(dir, "final.webm"), (p, f) => encodeOpus(p, f, enc.opusKbps));
        const aac = await encodeWithin(pcm, path.join(dir, "final.m4a"), (p, f) => encodeAac(p, f, enc.aacKbps));
        await fs.writeFile(path.join(dir, "waveform.png"), await waveformPng(pcm));
        await fs.writeFile(path.join(dir, "workflow.json"), JSON.stringify(graph, null, 2));
        if (r.loop) {
          await encodeWithin(repeat(pcm, 3), path.join(dir, "loop-test.webm"), (p, f) => encodeOpus(p, f, enc.opusKbps));
          written.push("loop-test.webm");
        }

        const record: AssetRecord = {
          name: r.name, type: kind, kind: r.loop ? "loop" : kind === "sound" ? "one-shot" : "track",
          version, status: "new", note: "",
          prompt: kind === "music" ? `${prompt} | lyrics: [Instrumental] | ${bpm} bpm | ${key}` : prompt,
          ...(imagined ? { shortPrompt: r.prompt } : {}),
          seed, seconds: Math.round(seconds(pcm) * 100) / 100,
          audio: {
            loop: r.loop, requestedSeconds: r.seconds, generatedSeconds: genSeconds,
            sampleRate: RATE, channels: pcm.channels, bpm, key,
            lufs: seconds(pcm) >= 0.4 ? round1(final.lufs) : null, truePeakDb: round1(Math.max(final.truePeakDb, aac.truePeakDb)), samplePeakDb: round1(final.samplePeakDb),
            note,
          },
          references: [],
          models: await engine.models(graph),
          workflow: { files: [{ file: wf.file, sha256: wf.sha256 }], sent: "workflow.json" },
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

const round1 = (n: number) => (Number.isFinite(n) ? Math.round(n * 10) / 10 : n);

export const soundRunner = (engine: Engine, library: Library, imaginer: Imaginer) => audioRunner("sound", engine, library, imaginer);
export const musicRunner = (engine: Engine, library: Library, imaginer: Imaginer) => audioRunner("music", engine, library, imaginer);
