import { spawn } from "node:child_process";
import sharp from "sharp";

/** Interleaved 32-bit float samples. */
export interface Pcm { data: Float32Array; rate: number; channels: number }

export const frames = (p: Pcm) => p.data.length / p.channels;
export const seconds = (p: Pcm) => frames(p) / p.rate;

/** Runs ffmpeg with an argument list (never a shell string). */
export function ffmpeg(args: string[], input?: Buffer, signal?: AbortSignal): Promise<{ stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", ["-hide_banner", "-nostdin", "-loglevel", "info", ...args], { stdio: ["pipe", "pipe", "pipe"], signal });
    const out: Buffer[] = [];
    let err = "";
    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.on("data", (d: Buffer) => { err += d.toString(); if (err.length > 200_000) err = err.slice(-100_000); });
    child.on("error", (e) => reject(new Error(signal?.aborted ? "ffmpeg was stopped" : `ffmpeg could not start: ${e.message}`)));
    child.on("close", (code) => code === 0
      ? resolve({ stdout: Buffer.concat(out), stderr: err })
      : reject(new Error(`ffmpeg failed (${code}): ${err.trim().split("\n").slice(-4).join(" | ")}`)));
    child.stdin.on("error", () => undefined);
    child.stdin.end(input ?? Buffer.alloc(0));
  });
}

export async function decode(input: Buffer, rate: number, channels: number): Promise<Pcm> {
  const { stdout } = await ffmpeg(["-i", "pipe:0", "-f", "f32le", "-acodec", "pcm_f32le", "-ac", String(channels), "-ar", String(rate), "pipe:1"], input);
  const data = new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.byteLength - (stdout.byteLength % 4)));
  return { data, rate, channels };
}

const raw = (p: Pcm) => ["-f", "f32le", "-ar", String(p.rate), "-ac", String(p.channels), "-i", "pipe:0"];
const bytes = (p: Pcm) => Buffer.from(p.data.buffer, p.data.byteOffset, p.data.byteLength);

/** WebM with Opus: plays in Chrome, Firefox, Android and Safari 17.4+, and loops without a gap. */
export async function encodeOpus(p: Pcm, file: string, kbps: number): Promise<void> {
  await ffmpeg([...raw(p), "-c:a", "libopus", "-b:a", `${kbps}k`, "-application", "audio", "-f", "webm", "-y", file], bytes(p));
}

/** FLAC: a smaller file with nothing lost. */
export async function encodeFlac(p: Pcm, file: string): Promise<void> {
  await ffmpeg([...raw(p), "-c:a", "flac", "-sample_fmt", "s32", "-f", "flac", "-y", file], bytes(p));
}

/** AAC in .m4a: the fallback for older iPhones. */
export async function encodeAac(p: Pcm, file: string, kbps: number): Promise<void> {
  await ffmpeg([...raw(p), "-c:a", "aac", "-b:a", `${kbps}k`, "-movflags", "+faststart", "-f", "ipod", "-y", file], bytes(p));
}

export interface Loudness { lufs: number; truePeakDb: number; samplePeakDb: number }

/** EBU R128 integrated loudness, true peak and sample peak. */
export async function measure(input: Pcm | Buffer): Promise<Loudness> {
  const args = Buffer.isBuffer(input) ? ["-i", "pipe:0"] : raw(input);
  const { stderr } = await ffmpeg([...args, "-af", "ebur128=peak=true+sample:framelog=verbose", "-f", "null", "-"], Buffer.isBuffer(input) ? input : bytes(input));
  const summary = stderr.slice(stderr.lastIndexOf("Summary:"));
  const num = (re: RegExp) => { const m = re.exec(summary); return m ? Number(m[1]) : NaN; };
  return {
    lufs: num(/I:\s+(-?[\d.]+|-inf) LUFS/),
    truePeakDb: num(/True peak:\s+Peak:\s+(-?[\d.]+|-inf) dBFS/),
    samplePeakDb: num(/Sample peak:\s+Peak:\s+(-?[\d.]+|-inf) dBFS/),
  };
}

export function peakDb(p: Pcm): number {
  let m = 0;
  for (const v of p.data) { const a = Math.abs(v); if (a > m) m = a; }
  return m > 0 ? 20 * Math.log10(m) : -Infinity;
}

export function gain(p: Pcm, db: number): Pcm {
  const g = 10 ** (db / 20);
  const data = new Float32Array(p.data.length);
  for (let i = 0; i < data.length; i++) data[i] = p.data[i]! * g;
  return { ...p, data };
}

export function slice(p: Pcm, fromFrame: number, toFrame: number): Pcm {
  return { ...p, data: p.data.slice(fromFrame * p.channels, toFrame * p.channels) };
}

/** Removes leading and trailing audio quieter than `thresholdDb`, keeping a few milliseconds. */
export function trimSilence(p: Pcm, thresholdDb: number, keepMs = 5, keepEndMs = keepMs): Pcm {
  const thr = 10 ** (thresholdDb / 20);
  const n = frames(p);
  const loud = (f: number) => { for (let c = 0; c < p.channels; c++) if (Math.abs(p.data[f * p.channels + c]!) > thr) return true; return false; };
  let start = 0;
  while (start < n && !loud(start)) start++;
  if (start === n) throw new Error("The generated audio is silent.");
  let end = n - 1;
  while (end > start && !loud(end)) end--;
  const kept = (ms: number) => Math.round((ms / 1000) * p.rate);
  return slice(p, Math.max(0, start - kept(keepMs)), Math.min(n, end + 1 + kept(keepEndMs)));
}

export function fade(p: Pcm, inMs: number, outMs: number): Pcm {
  const data = new Float32Array(p.data);
  const n = frames(p);
  const fin = Math.min(n, Math.round((inMs / 1000) * p.rate));
  const fout = Math.min(n, Math.round((outMs / 1000) * p.rate));
  for (let f = 0; f < fin; f++) for (let c = 0; c < p.channels; c++) data[f * p.channels + c]! *= f / fin;
  for (let k = 0; k < fout; k++) {
    const f = n - 1 - k;
    for (let c = 0; c < p.channels; c++) data[f * p.channels + c]! *= k / fout;
  }
  return { ...p, data };
}

/**
 * Makes a seamless loop of `loopFrames`: the audio just after the loop point is
 * faded out over the first `xfFrames` while the start fades in (equal power),
 * so the end of the loop flows straight back into its beginning.
 */
export function crossfadeLoop(p: Pcm, loopFrames: number, xfFrames: number): Pcm {
  if (loopFrames + xfFrames > frames(p)) throw new Error("not enough audio for the loop crossfade");
  const ch = p.channels;
  const data = p.data.slice(0, loopFrames * ch);
  for (let f = 0; f < xfFrames; f++) {
    const t = (f + 0.5) / xfFrames;
    const fadeIn = Math.sin((t * Math.PI) / 2), fadeOut = Math.cos((t * Math.PI) / 2);
    for (let c = 0; c < ch; c++) {
      data[f * ch + c] = p.data[f * ch + c]! * fadeIn + p.data[(loopFrames + f) * ch + c]! * fadeOut;
    }
  }
  return { ...p, data };
}

export function repeat(p: Pcm, times: number): Pcm {
  const data = new Float32Array(p.data.length * times);
  for (let i = 0; i < times; i++) data.set(p.data, i * p.data.length);
  return { ...p, data };
}

/** Peak limiter. For a loop it runs over three copies and keeps the middle, so the loop point stays seamless. */
export async function limit(p: Pcm, ceilingDb: number, loop: boolean): Promise<Pcm> {
  const input = loop ? repeat(p, 3) : p;
  const { stdout } = await ffmpeg([...raw(input), "-af", `alimiter=limit=${10 ** (ceilingDb / 20)}:attack=5:release=60:level=disabled:latency=1`,
    "-f", "f32le", "-ac", String(p.channels), "-ar", String(p.rate), "pipe:1"], bytes(input));
  const n = frames(p);
  const data = new Float32Array(n * p.channels);
  const all = new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.byteLength - (stdout.byteLength % 4)));
  const from = (loop ? n : 0) * p.channels;
  data.set(all.subarray(from, from + data.length));
  return { ...p, data };
}

/** A waveform picture the assistant can look at. */
export async function waveformPng(p: Pcm, width = 1200, height = 240): Promise<Buffer> {
  const img = Buffer.alloc(width * height * 3, 255);
  const n = frames(p);
  const mid = height / 2;
  for (let x = 0; x < width; x++) {
    let lo = 0, hi = 0;
    const a = Math.floor((x * n) / width), b = Math.max(a + 1, Math.floor(((x + 1) * n) / width));
    for (let f = a; f < b && f < n; f++) {
      let v = 0;
      for (let c = 0; c < p.channels; c++) v += p.data[f * p.channels + c]!;
      v /= p.channels;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    const y0 = Math.max(0, Math.floor(mid - hi * mid)), y1 = Math.min(height - 1, Math.ceil(mid - lo * mid));
    for (let y = y0; y <= y1; y++) img.set([30, 90, 160], (y * width + x) * 3);
  }
  for (let x = 0; x < width; x++) img.set([200, 200, 200], (Math.round(mid) * width + x) * 3);
  return sharp(img, { raw: { width, height, channels: 3 } }).png().toBuffer();
}
