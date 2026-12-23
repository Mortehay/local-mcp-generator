import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { encodeWithin, finishMusic, finishSound, musicTags } from "../audio-jobs.js";
import { type Pcm, crossfadeLoop, decode, encodeAac, encodeOpus, frames, limit, measure, peakDb, seconds, trimSilence } from "../audio.js";
import { toneWav } from "./fake-comfy.js";

const RATE = 48_000;

function sine(sec: number, hz: number, amp: number, channels = 1, silenceBefore = 0): Pcm {
  const n = Math.round(sec * RATE), pad = Math.round(silenceBefore * RATE);
  const data = new Float32Array((n + pad) * channels);
  for (let f = 0; f < n; f++) for (let c = 0; c < channels; c++) data[(f + pad) * channels + c] = amp * Math.sin((2 * Math.PI * hz * f) / RATE);
  return { data, rate: RATE, channels };
}

/** Largest jump between neighbouring samples of channel 0, including the jump from the end back to the start. */
function jumps(p: Pcm): { inside: number; wrap: number } {
  let inside = 0;
  for (let f = 1; f < frames(p); f++) inside = Math.max(inside, Math.abs(p.data[f * p.channels]! - p.data[(f - 1) * p.channels]!));
  return { inside, wrap: Math.abs(p.data[0]! - p.data[(frames(p) - 1) * p.channels]!) };
}

describe("audio finishing", () => {
  it("decodes what ComfyUI returns and trims silence", async () => {
    const p = await decode(toneWav(2), RATE, 1);
    expect(p.channels).toBe(1);
    expect(seconds(p)).toBeCloseTo(2, 2);
    expect(seconds(trimSilence(p, -50, 0))).toBeCloseTo(1.7, 1);
  });

  it("cuts a one-shot to length with its peak at -1 dBFS", async () => {
    const { pcm } = finishSound(await decode(toneWav(1.3), RATE, 1), { name: "x", prompt: "xxx", seconds: 0.8, count: 1, loop: false });
    expect(seconds(pcm)).toBeCloseTo(0.8, 2);
    expect(peakDb(pcm)).toBeCloseTo(-1, 2);
    expect(Math.abs(pcm.data[pcm.data.length - 1]!)).toBeLessThan(0.01);
  });

  it("makes loops with no click where the end meets the start", () => {
    const src = sine(3, 233.3, 0.5); // the period does not divide the loop length, so a plain cut would click
    const plain = { ...src, data: src.data.slice(0, RATE * 2) };
    expect(jumps(plain).wrap).toBeGreaterThan(jumps(plain).inside * 3);
    const loop = crossfadeLoop(src, RATE * 2, RATE / 4);
    expect(frames(loop)).toBe(RATE * 2);
    expect(jumps(loop).wrap).toBeLessThanOrEqual(jumps(loop).inside * 1.01);
  });

  it("limits peaks without shifting the audio, also across the loop point", async () => {
    const p = sine(2, 110, 0.99, 2);
    for (const loop of [false, true]) {
      const out = await limit(p, -3, loop);
      expect(frames(out)).toBe(frames(p));
      expect(peakDb(out)).toBeLessThan(-2.5);
      let dot = 0, a = 0, b = 0;
      for (let i = RATE; i < RATE * 2; i++) { dot += p.data[i]! * out.data[i]!; a += p.data[i]! ** 2; b += out.data[i]! ** 2; }
      expect(dot / Math.sqrt(a * b)).toBeGreaterThan(0.99);
    }
  });

  it("sets music to about -16 LUFS with true peaks under -1 dBTP and loops to whole bars", async () => {
    const src = sine(30, 220, 0.9, 2, 0.5);
    const { pcm } = await finishMusic(src, { name: "x", prompt: "xxx", seconds: 20, count: 1, loop: true }, 120);
    expect(seconds(pcm)).toBeCloseTo(20, 3); // 10 bars of 2 s at 120 bpm
    const m = await measure(pcm);
    expect(Math.abs(m.lufs + 16)).toBeLessThan(1);
    expect(m.truePeakDb).toBeLessThanOrEqual(-1);
  });

  it("reports when the model ended a track early", async () => {
    const { pcm, note } = await finishMusic(sine(12, 220, 0.3, 2), { name: "x", prompt: "xxx", seconds: 30, count: 1, loop: false }, 90);
    expect(seconds(pcm)).toBeCloseTo(12, 1);
    expect(note).toMatch(/ended early/);
  });

  it("writes WebM Opus and AAC files that decode back", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "forge-audio-"));
    const p = sine(1, 440, 0.5, 2);
    await encodeOpus(p, path.join(dir, "a.webm"), 96);
    await encodeAac(p, path.join(dir, "a.m4a"), 128);
    for (const f of ["a.webm", "a.m4a"]) {
      const back = await decode(await fs.readFile(path.join(dir, f)), RATE, 2);
      expect(seconds(back)).toBeGreaterThan(0.95);
      expect(peakDb(back)).toBeGreaterThan(-8);
    }
    expect((await fs.stat(path.join(dir, "a.webm"))).size).toBeLessThan(20_000);
    await fs.rm(dir, { recursive: true });
  });

  it("keeps encoded files under -1 dBTP even when the codec overshoots", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "forge-audio-"));
    const sq = sine(2, 150, 1, 2);
    for (let i = 0; i < sq.data.length; i++) sq.data[i] = Math.sign(sq.data[i]!) * 0.89; // square wave at -1 dBFS
    for (const [f, enc] of [["a.webm", (p: Pcm, o: string) => encodeOpus(p, o, 96)], ["a.m4a", (p: Pcm, o: string) => encodeAac(p, o, 128)]] as const) {
      const m = await encodeWithin(sq, path.join(dir, f), enc);
      expect(m.truePeakDb).toBeLessThanOrEqual(-1);
    }
    await fs.rm(dir, { recursive: true });
  });

  it("always asks ACE-Step for an instrumental", () => {
    expect(musicTags("dark forge, anvils.")).toBe("dark forge, anvils, instrumental");
    expect(musicTags("Instrumental synthwave")).toBe("Instrumental synthwave");
  });
});
