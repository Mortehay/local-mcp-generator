import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { type Pcm, decode, encodeAac, encodeFlac, encodeOpus, fade, gain, measure, seconds, trimSilence, waveformPng } from "./audio.js";
import { encodeWithin, toLoudness } from "./audio-jobs.js";
import type { Engine } from "./engine.js";
import { MAX_SEED } from "./image.js";
import type { JobContext } from "./jobs.js";
import { type AssetRecord, type Library, NotFound } from "./library.js";
import { clientRefField, Name } from "./names.js";
import type { VoiceSample } from "./tts.js";

export const SPEECH_MODELS = {
  design: "tts/Qwen3-TTS-12Hz-1.7B-VoiceDesign/model.safetensors",
  speak: "tts/Qwen3-TTS-12Hz-1.7B-Base/model.safetensors",
} as const;

export const SpeechRequest = z.object({
  name: Name.describe("Asset name, e.g. intro-narration"),
  text: z.string().trim().min(2).max(5000).describe("The words to say, in English. Punctuation sets the pauses; an empty line makes a longer one. Write numbers and abbreviations the way they are said"),
  voice: z.string().trim().min(3).max(600).optional()
    .describe("A new voice in your own words: age, man or woman, tone, pace, accent, mood, e.g. 'an old man with a deep, hoarse voice, slow and grim, telling a story by the fire'"),
  sameVoiceAs: z.string().max(70).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*@v\d{3}$/, "use a speech version like narrator@v001").optional()
    .describe("Speak in the voice of this earlier speech version instead, e.g. narrator@v001. Use it to keep one narrator through a whole story"),
  count: z.number().int().min(1).max(4).default(1).describe("Number of versions, each with seed, seed+1, …. With voice, each version is a different voice that fits the description"),
  seed: z.number().int().min(0).max(MAX_SEED).optional(),
  ...clientRefField,
}).refine((r) => (r.voice === undefined) !== (r.sameVoiceAs === undefined), { path: ["voice"], message: "give either voice or sameVoiceAs, not both" });
export type SpeechRequest = z.infer<typeof SpeechRequest>;

const RATE = 48_000;
const PAUSE = 0.35, PARAGRAPH_PAUSE = 0.8;
const PIECE = 300;

/** Splits a text into pieces short enough to be read in one go, at sentence ends; `pause` is the silence after each. */
export function pieces(text: string): { text: string; pause: number; paragraph: number }[] {
  const out: { text: string; pause: number; paragraph: number }[] = [];
  const sentences = new Intl.Segmenter("en", { granularity: "sentence" });
  for (const [i, paragraph] of text.split(/\n\s*\n/).map((p) => p.replace(/\s+/g, " ").trim()).filter(Boolean).entries()) {
    let piece = "";
    const push = () => { if (piece.trim()) out.push({ text: piece.trim(), pause: PAUSE, paragraph: i + 1 }); piece = ""; };
    for (const { segment } of sentences.segment(paragraph)) {
      for (const part of segment.length > PIECE ? segment.match(new RegExp(`.{1,${PIECE}}(?:\\s|$)|\\S{${PIECE}}`, "g")) ?? [segment] : [segment]) {
        if (piece.length + part.length > PIECE) push();
        piece += part;
      }
    }
    push();
    if (out.length) out.at(-1)!.pause = PARAGRAPH_PAUSE;
  }
  return out;
}

/** Puts the pieces after each other with their pauses, all equally loud, and says when each one starts. */
export async function join(parts: { pcm: Pcm; pause: number }[]): Promise<{ pcm: Pcm; times: { start: number; seconds: number }[] }> {
  const chunks: Float32Array[] = [], times: { start: number; seconds: number }[] = [];
  let length = 0;
  for (const [i, { pcm, pause }] of parts.entries()) {
    const p = fade(trimSilence(pcm, -45, 30, i < parts.length - 1 ? 30 : 180), 5, 15);
    // Below 0.4 s there is too little to measure.
    const { lufs } = seconds(p) >= 0.4 ? await measure(p) : { lufs: NaN };
    chunks.push(Number.isFinite(lufs) && parts.length > 1 ? gain(p, -20 - lufs).data : p.data);
    times.push({ start: round(length / RATE, 2), seconds: round(seconds(p), 2) });
    if (i < parts.length - 1) chunks.push(new Float32Array(Math.round(pause * RATE)));
    length = chunks.reduce((n, c) => n + c.length, 0);
  }
  const data = new Float32Array(length);
  let at = 0;
  for (const c of chunks) { data.set(c, at); at += c.length; }
  return { pcm: { data, rate: RATE, channels: 1 }, times };
}

/** The voice of an earlier speech version. */
export async function voiceOf(library: Library, id: string): Promise<VoiceSample & { voice: string }> {
  const [name, version] = id.split("@") as [string, string];
  const { record, dir } = await library.record(name, version);
  if (!record.speech) throw new NotFound(`${id} is not speech, so it has no voice to copy.`);
  return { wav: await fs.readFile(path.join(dir, "voice-sample.wav")), text: record.speech.sampleText, voice: record.speech.voice };
}

export function speechRunner(engine: Engine, library: Library) {
  return async (ctx: JobContext): Promise<void> => {
    const r = SpeechRequest.parse(ctx.job.request);
    const parts = pieces(r.text);
    const source = r.sameVoiceAs ? await voiceOf(library, r.sameVoiceAs) : undefined;
    await engine.useGroup("speech");

    for (let i = 0; i < r.count; i++) {
      const label = await ctx.step(`version ${i + 1}`, async (signal) => {
        const started = Date.now(), seed = r.seed! + i;
        const spoken: { pcm: Pcm; pause: number }[] = [], used = new Set<string>();
        let sample: VoiceSample | undefined = source;
        for (const [n, part] of parts.entries()) {
          await ctx.setState("running", `speaking ${i + 1} of ${r.count}${parts.length > 1 ? `, part ${n + 1} of ${parts.length}` : ""}`);
          const file = sample ? SPEECH_MODELS.speak : SPEECH_MODELS.design;
          used.add(file);
          const wav = await engine.speak(ctx.job.id, file, () => sample
            ? engine.tts.speak(part.text, sample, seed, signal)
            : engine.tts.design(part.text, r.voice!, seed, signal), (b) => decode(b, RATE, 1).then(seconds));
          // The first piece sets the voice; the rest copy it, or every piece would get a new speaker.
          sample ??= { wav, text: part.text };
          spoken.push({ pcm: await decode(wav, RATE, 1), pause: part.pause });
        }

        await ctx.setState("processing", `finishing ${i + 1} of ${r.count}`);
        const { pcm: whole, times } = await join(spoken);
        const pcm = await toLoudness(whole, -16, -1);
        const { version, dir } = await library.newVersion("speech", r.name);
        await encodeFlac(whole, path.join(dir, "original.flac"));
        await fs.writeFile(path.join(dir, "voice-sample.wav"), sample!.wav);
        const final = await encodeWithin(pcm, path.join(dir, "final.webm"), (p, f) => encodeOpus(p, f, 64));
        const aac = await encodeWithin(pcm, path.join(dir, "final.m4a"), (p, f) => encodeAac(p, f, 96));
        await fs.writeFile(path.join(dir, "waveform.png"), await waveformPng(pcm));

        const record: AssetRecord = {
          name: r.name, type: "speech", kind: "narration", version, status: "new", note: "",
          prompt: r.text, seed, seconds: round(seconds(pcm), 2),
          speech: { voice: source?.voice ?? r.voice!, sameVoiceAs: r.sameVoiceAs, sampleText: sample!.text, parts: parts.map((p, n) => ({ text: p.text, paragraph: p.paragraph, ...times[n]! })) },
          audio: {
            loop: false, sampleRate: RATE, channels: 1, lufs: seconds(pcm) >= 0.4 ? round(final.lufs, 1) : null,
            truePeakDb: round(Math.max(final.truePeakDb, aac.truePeakDb), 1), samplePeakDb: round(final.samplePeakDb, 1),
          },
          references: [], models: await engine.modelUses([...used]), workflow: { files: [], sent: "" }, comfyui: {},
          jobId: ctx.job.id, files: ["original.flac", "voice-sample.wav", "final.webm", "final.m4a", "waveform.png", "record.json"],
          createdAt: new Date().toISOString(), secondsTaken: round((Date.now() - started) / 1000, 1),
        };
        await library.writeRecord(dir, record);
        return `${r.name}@${version}`;
      });
      await ctx.addVersion(label);
      await ctx.progress(i + 1, `finished ${i + 1} of ${r.count}`);
    }
  };
}

const round = (n: number, d: number) => (Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : n);
