import { type Pcm, frames, seconds } from "./audio.js";

const db = (x: number) => (x > 0 ? 20 * Math.log10(x) : -120);

/** The level in dB of each stretch of `ms` milliseconds. */
export function levels(p: Pcm, ms: number): number[] {
  const step = Math.max(1, Math.round((ms / 1000) * p.rate)) * p.channels;
  const out: number[] = [];
  for (let a = 0; a < p.data.length; a += step) {
    const b = Math.min(p.data.length, a + step);
    let sum = 0;
    for (let i = a; i < b; i++) sum += p.data[i]! ** 2;
    out.push(db(Math.sqrt(sum / (b - a))));
  }
  return out;
}

/** Flat tops: places where the wave sits at its highest value for several samples in a row, as clipping leaves it. */
export function flatTops(p: Pcm): { peakDb: number; places: number; perSecond: number } {
  let peak = 0;
  for (const v of p.data) peak = Math.max(peak, Math.abs(v));
  let places = 0;
  const top = peak * 0.9995;
  for (let c = 0; c < p.channels; c++) {
    let run = 0;
    for (let i = c; i < p.data.length; i += p.channels) {
      run = Math.abs(p.data[i]!) >= top ? run + 1 : 0;
      if (run === 4) places++;
    }
  }
  return { peakDb: db(peak), places, perSecond: places / Math.max(0.1, seconds(p)) };
}

export interface AudioFacts {
  seconds: number;
  /** Quiet before and after the sound, and the longest quiet stretch inside it, in seconds. */
  lead: number; tail: number; gap: number;
  /** The loudest tenth of a second, in dB below full scale. */
  loudest: number;
  /** Share of the time that is within 30 dB of the loudest part. */
  busy: number;
  /** Level just before the closing fade, in dB relative to the loudest part. */
  end: number;
  /** The step in the wave where a loop starts again, against the steps around it, and the change in level there in dB. */
  seamJump: number; seamLevel: number;
  clipped: { peakDb: number; places: number; perSecond: number };
}

export function audioFacts(final: Pcm, original: Pcm): AudioFacts {
  const fine = levels(final, 10), loudest = Math.max(...levels(final, 100));
  const quiet = (v: number) => v < loudest - 45;
  let lead = 0, tail = 0, gap = 0, run = 0;
  while (lead < fine.length && quiet(fine[lead]!)) lead++;
  while (tail < fine.length - lead && quiet(fine[fine.length - 1 - tail]!)) tail++;
  for (const v of fine.slice(lead, fine.length - tail)) { run = quiet(v) ? run + 1 : 0; gap = Math.max(gap, run); }

  const ch = final.channels, n = frames(final);
  const at = (f: number, c: number) => final.data[((f + n) % n) * ch + c]!;
  let seamJump = 0;
  for (let c = 0; c < ch; c++) {
    let usual = 0;
    const around = Math.min(960, n >> 2);
    for (let f = -around; f < around; f++) if (f) usual = Math.max(usual, Math.abs(at(f, c) - at(f - 1, c)));
    seamJump = Math.max(seamJump, Math.abs(at(0, c) - at(-1, c)) / Math.max(usual, 1e-4));
  }
  const part = (from: number, to: number) => Math.max(-90, levels({ ...final, data: final.data.slice(Math.max(0, from) * ch, to * ch) }, 1e9)[0] ?? -90);
  const ms = (x: number) => Math.round((x / 1000) * final.rate);
  return {
    seconds: seconds(final), lead: lead / 100, tail: tail / 100, gap: gap / 100, loudest,
    busy: fine.filter((v) => v > loudest - 30).length / fine.length,
    end: part(n - ms(70), n - ms(20)) - loudest,
    seamJump, seamLevel: part(0, ms(150)) - part(n - ms(150), n),
    clipped: flatTops(original),
  };
}
