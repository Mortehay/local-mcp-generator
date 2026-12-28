import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { type Pcm, crossfadeLoop, decode, encodeAac, encodeFlac, encodeOpus, fade, frames, gain, measure, peakDb, repeat, seconds, slice, waveformPng } from "./audio.js";
import { encodeWithin, toLoudness } from "./audio-jobs.js";
import { type AssetRecord, type Library, NotFound, type SpeechPart } from "./library.js";
import { Name } from "./names.js";

const AudioId = z.string().max(70).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*@v\d{3}$/, "use a version like forge-fire@v001");
const level = (usual: number) => z.number().min(-40).max(6).default(usual);

export const MixRequest = z.object({
  name: Name.describe("Asset name of the mix, e.g. chapter-one-mix"),
  speech: AudioId.describe("The speech version to mix, e.g. chapter-one@v001"),
  paragraphs: z.object({ from: z.number().int().min(1), to: z.number().int().min(1) }).refine((p) => p.to >= p.from, "to can't be before from").optional()
    .describe("Use only these paragraphs of the speech, first and last, to split a long reading into short mixes. Paragraphs keep their numbers, and sounds at paragraphs outside are left out"),
  music: z.object({
    from: AudioId.describe("A music version from the library"),
    level: level(-8).describe("Loudness against the voice in dB while nobody speaks: 0 is as loud as the voice, -20 is faint"),
  }).optional().describe("Plays from start to end, repeated when it is shorter"),
  sounds: z.array(z.object({
    from: AudioId.describe("A sound version from the library"),
    level: level(-10).describe("Loudness against the voice in dB"),
    throughout: z.boolean().default(false).describe("Repeat it under the whole mix, for fire, wind or rain. Best with a sound made as a loop"),
    paragraph: z.number().int().min(1).optional().describe("Play it once at the start of this paragraph of the text, counted from 1. Without it, at the start of the speech"),
    offset: z.number().min(-20).max(600).default(0).describe("Seconds later than that, or earlier when below 0"),
  })).max(20).default([]).describe("Up to 20 sounds. The same sound may be used more than once"),
  duck: z.number().min(0).max(24).default(8).describe("How many dB the music goes down while the voice speaks"),
  leadIn: z.number().min(0).max(30).default(3).describe("Seconds of music and sounds before the voice"),
  leadOut: z.number().min(0).max(30).default(5).describe("Seconds after the voice, fading out"),
}).refine((r) => r.music || r.sounds.length, { path: ["music"], message: "give music, sounds or both" });
export type MixRequest = z.infer<typeof MixRequest>;

const RATE = 48_000, VOICE_LUFS = -16;

/** The pieces of a speech a mix uses, timed from its first word, with where that is in the speech and how long it lasts. */
export function chosen(speech: AssetRecord, range?: MixRequest["paragraphs"]): { parts: SpeechPart[]; from: number; seconds: number; count: number } {
  const all = speech.speech!.parts, count = new Set(all.map((p) => p.paragraph)).size;
  if (!range) return { parts: all, from: 0, seconds: speech.seconds!, count };
  if (range.to > count) throw new NotFound(`${speech.name}@${speech.version} has ${count} paragraph${count === 1 ? "" : "s"}, so there is no paragraph ${range.to}.`);
  const parts = all.filter((p) => p.paragraph >= range.from && p.paragraph <= range.to), from = parts[0]!.start, last = parts.at(-1)!;
  return { parts: parts.map((p) => ({ ...p, start: p.start - from })), from, seconds: last.start + last.seconds - from, count };
}

/** Brings a source to the voice's loudness plus `db`. Sounds too short to measure are set by their peak. */
async function levelled(p: Pcm, db: number): Promise<Pcm> {
  const { lufs } = seconds(p) >= 0.4 ? await measure(p) : { lufs: NaN };
  return gain(p, db + (Number.isFinite(lufs) && lufs > -70 ? VOICE_LUFS - lufs : -6 - peakDb(p)));
}

/** Repeats a source until it fills `length` frames; one that isn't a loop is crossfaded into itself. */
export function filled(p: Pcm, isLoop: boolean, length: number): Pcm {
  if (frames(p) >= length) return slice(p, 0, length);
  const xf = Math.min(2 * p.rate, frames(p) >> 2);
  const loop = isLoop ? p : crossfadeLoop(p, frames(p) - xf, xf);
  return slice(repeat(loop, Math.ceil(length / frames(loop))), 0, length);
}

/** For every 10 ms, how far the music is down: 0 in silence, 1 while the voice speaks. It goes down just before a word and comes back slowly. */
export function speaking(voice: Pcm, before: number, length: number): Float32Array {
  const step = voice.rate / 100, out = new Float32Array(Math.ceil(length / step));
  for (let i = 0; i < out.length; i++) {
    let peak = 0;
    for (let f = i * step - before; f < (i + 1) * step - before; f++) if (f >= 0) peak = Math.max(peak, Math.abs(voice.data[f * voice.channels] ?? 0));
    out[i] = peak > 0.01 ? 1 : 0;
  }
  // Gaps between words don't count as silence.
  for (let i = out.length - 1, last = Infinity; i >= 0; i--) { if (out[i]) { if (last - i < 60) out.fill(1, i, last); last = i; } }
  for (let i = out.length - 2; i >= 0; i--) out[i] = Math.max(out[i]!, out[i + 1]! - 1 / 40);
  for (let i = 1; i < out.length; i++) out[i] = Math.max(out[i]!, out[i - 1]! - 1 / 120);
  return out;
}

function add(to: Pcm, from: Pcm, at: number, down?: { by: number; curve: Float32Array }): void {
  const step = to.rate / 100;
  for (let f = Math.max(0, -at); f < frames(from) && f + at < frames(to); f++) {
    const t = f + at;
    const g = down ? 10 ** ((-down.by * down.curve[Math.floor(t / step)]!) / 20) : 1;
    for (let c = 0; c < 2; c++) to.data[t * 2 + c]! += from.data[f * 2 + c]! * g;
  }
}

/** The words of these pieces, with an empty line between paragraphs. */
const textOf = (parts: SpeechPart[]) => parts.reduce((all, p, i) => all + (!i ? "" : parts[i - 1]!.paragraph === p.paragraph ? " " : "\n\n") + p.text, "");

/** Puts the voice in the middle and everything else around it. Uses the processor only. */
export async function mixSpeech(library: Library, r: MixRequest): Promise<AssetRecord> {
  const started = Date.now();
  const load = async (id: string, types: string[]) => {
    const [name, version] = id.split("@") as [string, string];
    const { record, dir } = await library.record(name, version);
    if (!types.includes(record.type)) throw new NotFound(`${id} is ${record.type}, and ${types.join(" or ")} is needed here.`);
    return { record, pcm: () => fs.readFile(path.join(dir, "final.webm")).then((b) => decode(b, RATE, 2)) };
  };
  const speech = await load(r.speech, ["speech"]);
  const music = r.music && await load(r.music.from, ["music"]);
  const sounds = await Promise.all(r.sounds.map(async (s) => ({ ...s, ...(await load(s.from, ["sound", "music"])) })));
  const used = chosen(speech.record, r.paragraphs);
  const starts = new Map<number, number>();
  for (const p of used.parts) if (!starts.has(p.paragraph)) starts.set(p.paragraph, p.start);
  for (const s of sounds) {
    if ((s.paragraph ?? 0) > used.count) throw new NotFound(`${r.speech} has ${used.count} paragraph${used.count === 1 ? "" : "s"}, so there is no paragraph ${s.paragraph}.`);
  }
  await library.assertNameFree(r.name, "mix");

  const whole = await levelled(await speech.pcm(), 0);
  const voice = r.paragraphs ? fade(slice(whole, Math.round(used.from * RATE), Math.round((used.from + used.seconds) * RATE)), 5, 20) : whole;
  const before = Math.round(r.leadIn * RATE), length = before + frames(voice) + Math.round(r.leadOut * RATE);
  const out: Pcm = { data: new Float32Array(length * 2), rate: RATE, channels: 2 };
  if (music) {
    add(out, filled(await levelled(await music.pcm(), r.music!.level), Boolean(music.record.audio?.loop), length), 0, { by: r.duck, curve: speaking(voice, before, length) });
  }
  for (const s of sounds) {
    if (s.paragraph && !starts.has(s.paragraph)) continue;
    const pcm = await levelled(await s.pcm(), s.level);
    if (s.throughout) add(out, filled(pcm, Boolean(s.record.audio?.loop), length), 0);
    else add(out, fade(pcm, 5, 20), before + Math.round(((s.paragraph ? starts.get(s.paragraph)! : 0) + s.offset) * RATE));
  }
  const bed = fade(out, Math.min(1500, r.leadIn * 1000), r.leadOut * 1000);
  add(bed, voice, before);

  const pcm = await toLoudness(bed, VOICE_LUFS, -1);
  const { version, dir } = await library.newVersion("mix", r.name);
  await encodeFlac(pcm, path.join(dir, "original.flac"));
  const final = await encodeWithin(pcm, path.join(dir, "final.webm"), (p, f) => encodeOpus(p, f, 128));
  const aac = await encodeWithin(pcm, path.join(dir, "final.m4a"), (p, f) => encodeAac(p, f, 160));
  await fs.writeFile(path.join(dir, "waveform.png"), await waveformPng(pcm));
  const sources = [speech, ...(music ? [music] : []), ...sounds].map((s) => s.record);
  const { name: _, ...settings } = r;
  const record: AssetRecord = {
    name: r.name, type: "mix", kind: "story", version, status: "new", note: "",
    prompt: r.paragraphs ? textOf(used.parts) : speech.record.prompt, seed: speech.record.seed, seconds: Math.round(seconds(pcm) * 100) / 100,
    mix: settings,
    audio: {
      loop: false, sampleRate: RATE, channels: 2, lufs: Math.round(final.lufs * 10) / 10,
      truePeakDb: Math.round(Math.max(final.truePeakDb, aac.truePeakDb) * 10) / 10, samplePeakDb: Math.round(final.samplePeakDb * 10) / 10,
    },
    references: [],
    models: [...new Map(sources.flatMap((u) => u.models).map((m) => [m.file, m])).values()],
    workflow: { files: [], sent: "" }, comfyui: {},
    files: ["original.flac", "final.webm", "final.m4a", "waveform.png", "record.json"],
    createdAt: new Date().toISOString(), secondsTaken: Math.round((Date.now() - started) / 100) / 10,
  };
  await library.writeRecord(dir, record);
  return record;
}
