import sharp from "sharp";
import { describe, expect, it } from "vitest";
import type { Pcm } from "../audio.js";
import { judge, type Measured } from "../check.js";
import { audioFacts } from "../check-audio.js";
import { cutoutFacts, rawPixels } from "../check-image.js";
import { DEFAULT_RULES, RulesInput } from "../check-rules.js";

const GREY = { r: 200, g: 200, b: 200 }, MARGIN = 16;
type Box = [x: number, y: number, w: number, h: number];

/** A brown subject on grey, and its cutout; `left` stays grey inside it, `gone` is cut out though it was drawn, `extra` lies beside it. */
async function facts(subject: Box, o: { left?: Box; gone?: Box; extra?: Box } = {}) {
  const W = 300, H = 300, [sx, sy, sw, sh] = subject;
  const inside = (b: Box | undefined, x: number, y: number) => !!b && x >= b[0] && y >= b[1] && x < b[0] + b[2] && y < b[1] + b[3];
  const picture = Buffer.alloc(W * H * 3), cut = Buffer.alloc((sw + 2 * MARGIN) * (sh + 2 * MARGIN) * 4);
  const brown = (x: number, y: number) => [90 + ((x * 7 + y * 3) % 40), 50 + ((x + y * 5) % 30), 20];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    picture.set(inside(subject, x, y) && !inside(o.left, x, y) ? brown(x, y) : [GREY.r, GREY.g, GREY.b], (y * W + x) * 3);
  }
  for (let y = 0; y < sh + 2 * MARGIN; y++) for (let x = 0; x < sw + 2 * MARGIN; x++) {
    const px = x + sx - MARGIN, py = y + sy - MARGIN, at = (y * (sw + 2 * MARGIN) + x) * 4;
    if (inside(o.extra, x, y) || inside(o.left, px, py)) cut.set([GREY.r, GREY.g, GREY.b, 255], at);
    else if (inside(subject, px, py) && !inside(o.gone, px, py)) cut.set([...brown(px, py), 255], at);
  }
  const png = (data: Buffer, width: number, height: number, channels: 3 | 4) => sharp(data, { raw: { width, height, channels } }).png().toBuffer();
  return cutoutFacts(await rawPixels(await png(cut, sw + 2 * MARGIN, sh + 2 * MARGIN, 4), true), await rawPixels(await png(picture, W, H, 3), false));
}

describe("picture measurements", () => {
  it("find nothing on a clean cutout", async () => {
    expect(await facts([60, 60, 150, 150])).toMatchObject({ cutOff: 0, leftover: 0, erased: 0, pale: 0, specks: 0, loose: 0, halo: 0 });
  });

  it("see a subject that runs out of the picture, and on which side", async () => {
    const f = await facts([60, 150, 150, 150]);
    expect(f.cutSide).toBe("bottom");
    expect(f.cutOff).toBeCloseTo(0.5, 2);
  });

  it("see background left inside or beside the subject, and drawing that was erased", async () => {
    expect((await facts([60, 60, 150, 150], { left: [110, 110, 40, 40] })).leftover).toBeCloseTo(1600 / 22500, 2);
    expect((await facts([60, 60, 150, 150], { gone: [110, 110, 40, 40] })).biggestErased).toBeGreaterThan(0.03);
    expect((await facts([60, 60, 150, 150], { extra: [3, 3, 6, 6] })).pale).toBe(1);
  });
});

const RATE = 48_000;
const tone = (seconds: number, level: (t: number) => number, channels = 1): Pcm => {
  const n = Math.round(seconds * RATE), data = new Float32Array(n * channels);
  for (let i = 0; i < n; i++) for (let c = 0; c < channels; c++) data[i * channels + c] = Math.sin((2 * Math.PI * 440 * i) / RATE) * level(i / RATE);
  return { data, rate: RATE, channels };
};

describe("sound measurements", () => {
  const dying = tone(1, (t) => 0.8 * Math.exp(-6 * t));
  it("hear silence at both ends and in the middle", () => {
    const f = audioFacts(tone(2, (t) => (t < 0.3 || t > 1.5 || (t > 0.8 && t < 1.2) ? 0 : 0.8)), dying);
    expect([f.lead, f.gap, f.tail].map((x) => Math.round(x * 10) / 10)).toEqual([0.3, 0.4, 0.5]);
  });

  it("tell a sound that dies away from one that stops while loud", () => {
    expect(audioFacts(dying, dying).end).toBeLessThan(-25);
    expect(audioFacts(tone(1, () => 0.8), dying).end).toBeGreaterThan(-3);
  });

  it("tell clipping from a sound that is only loud", () => {
    const loud = tone(1, () => 0.99, 2), over = tone(1, () => 3, 2);
    expect(audioFacts(dying, loud).clipped.places).toBe(0);
    expect(audioFacts(dying, { ...over, data: over.data.map((v) => Math.max(-1, Math.min(1, v))) }).clipped.perSecond).toBeGreaterThan(100);
  });

  it("find a jump where a loop starts again", () => {
    expect(audioFacts(tone(1, () => 0.8), dying).seamJump).toBeLessThan(1.2);
    const cut = tone(1 + 0.25 / 440, () => 0.8);
    expect(audioFacts(cut, dying).seamJump).toBeGreaterThan(5);
  });
});

describe("check rules", () => {
  const m = (readings: Measured["readings"]): Measured => ({ edition: 1, checkedAt: "2026-12-25T00:00:00.000Z", readings, notes: [] });

  it("explain both what is wrong and why nothing is", () => {
    const wrong = judge(m({ cut_off: { value: 14.2, side: "bottom" }, halo: { value: 0 } }), DEFAULT_RULES);
    expect(wrong).toMatchObject({ verdict: "warn", problems: [{ code: "cut_off", detail: "The subject is cut off at the bottom edge, along 14% of that side." }] });
    expect(judge(m({ cut_off: { value: 40, side: "left" } }), DEFAULT_RULES).verdict).toBe("bad");
    expect(judge(m({ cut_off: { value: 0, side: "" }, halo: { value: 0 } }), DEFAULT_RULES)).toMatchObject({
      verdict: "ok", problems: [], summary: "No problems found: the whole subject is in the picture, a clean outline.",
    });
  });

  it("follow changed limits, words and switches", () => {
    const r = RulesInput.parse({ cut_off: { warn: 1, text: "Cropped on the {side}." }, halo: { on: false } });
    expect(judge(m({ cut_off: { value: 1.5, side: "top" }, halo: { value: 90 } }), r)).toMatchObject({ summary: "Cropped on the top.", problems: [{ code: "cut_off" }] });
    expect(r.quiet).toEqual(DEFAULT_RULES.quiet);
  });

  it("accept the defaults and refuse mistakes", () => {
    expect(RulesInput.parse(DEFAULT_RULES)).toEqual(DEFAULT_RULES);
    for (const bad of [
      { cutoff: {} }, { cut_off: { wrn: 1 } }, { cut_off: { warn: "2" } }, { cut_off: { text: "" } }, { cut_off: { text: "{colour}" } },
      { cut_off: { warn: 20, bad: 10 } }, { quiet: { warn: -30, bad: -20 } }, [], null,
    ]) expect(RulesInput.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
});
