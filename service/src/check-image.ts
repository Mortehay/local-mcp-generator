import sharp from "sharp";

export interface Raw { data: Buffer; width: number; height: number; channels: number }
type Colour = [number, number, number];

export const rawPixels = async (file: string | Buffer, alpha: boolean): Promise<Raw> => {
  const s = sharp(file);
  const { data, info } = await (alpha ? s.ensureAlpha() : s.removeAlpha()).toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
};

const far = (d: Buffer, i: number, c: Colour) => Math.max(Math.abs(d[i]! - c[0]), Math.abs(d[i + 1]! - c[1]), Math.abs(d[i + 2]! - c[2]));

/** The middle colour of the picture's rim, and how much of the rim looks like it. */
export function backdrop(p: Raw): { colour: Colour; share: number } {
  const at: number[] = [];
  for (let x = 0; x < p.width; x++) at.push(x, (p.height - 1) * p.width + x);
  for (let y = 0; y < p.height; y++) at.push(y * p.width, y * p.width + p.width - 1);
  const colour = [0, 1, 2].map((k) => at.map((i) => p.data[i * p.channels + k]!).sort((a, b) => a - b)[at.length >> 1]!) as Colour;
  return { colour, share: at.filter((i) => far(p.data, i * p.channels, colour) <= 24).length / at.length };
}

/** Groups touching pixels for which `inside` is true; corners don't count as touching. */
export function regions(width: number, height: number, inside: (i: number) => boolean): { label: Int32Array; sizes: number[]; atEdge: boolean[]; first: number[] } {
  const label = new Int32Array(width * height), stack = new Int32Array(width * height);
  const sizes = [0], atEdge = [false], first = [0];
  for (let s = 0; s < label.length; s++) {
    if (label[s] || !inside(s)) continue;
    const id = sizes.length;
    let top = 0, size = 0, edge = false;
    stack[top++] = s; label[s] = id;
    while (top) {
      const i = stack[--top]!, x = i % width, y = (i / width) | 0;
      size++;
      if (!x || !y || x === width - 1 || y === height - 1) edge = true;
      for (const n of [x ? i - 1 : -1, x < width - 1 ? i + 1 : -1, y ? i - width : -1, y < height - 1 ? i + width : -1]) {
        if (n >= 0 && !label[n] && inside(n)) { label[n] = id; stack[top++] = n; }
      }
    }
    sizes.push(size); atEdge.push(edge); first.push(s);
  }
  return { label, sizes, atEdge, first };
}

/** Where a trimmed cutout sat in the picture it was cut from: the only place where its solid pixels match. */
export function placeOf(cut: Raw, original: Raw, margin = 16): { left: number; top: number } | undefined {
  const w = cut.width - 2 * margin, h = cut.height - 2 * margin;
  if (w < 1 || h < 1 || w > original.width || h > original.height) return undefined;
  const probes: number[][] = [];
  for (let n = 0; n < 4000 && probes.length < 60; n++) {
    const x = (n * 7919) % w, y = (n * 104729) % h, i = ((y + margin) * cut.width + x + margin) * 4;
    if (cut.data[i + 3] === 255) probes.push([x, y, cut.data[i]!, cut.data[i + 1]!, cut.data[i + 2]!]);
  }
  if (probes.length < 20) return undefined;
  let best = { left: 0, top: 0, off: Infinity };
  for (let top = 0; top <= original.height - h; top++) for (let left = 0; left <= original.width - w; left++) {
    let off = 0;
    for (const [x, y, r, g, b] of probes) {
      off += far(original.data, ((top + y!) * original.width + left + x!) * original.channels, [r!, g!, b!]);
      if (off >= best.off) break;
    }
    if (off < best.off) best = { left, top, off };
  }
  return best.off <= probes.length * 6 ? best : undefined;
}

export interface CutoutFacts {
  /** Longest straight run of solid pixels lying on the picture's rim, as a share of that side. */
  cutOff: number; cutSide: string;
  /** Background left inside the outline, as shares of the subject's area. */
  leftover: number; biggestLeftover: number;
  /** Drawing that was made see-through by mistake. */
  erased: number; biggestErased: number;
  /** Loose bits away from the subject. */
  specks: number; pale: number; loose: number;
  /** Share of the outline that still has a rim in the background's colour. */
  halo: number;
}

export function cutoutFacts(cut: Raw, original: Raw, margin = 16): CutoutFacts {
  const { width: W, height: H, data: d } = cut;
  const bg = backdrop(original).colour;
  const alpha = (i: number) => d[i * 4 + 3]!;
  const like = (i: number, t: number) => far(d, i * 4, bg) <= t;
  let area = 0;
  for (let i = 0; i < W * H; i++) if (alpha(i) > 127) area++;
  area ||= 1;

  const place = placeOf(cut, original, margin);
  let cutOff = 0, cutSide = "";
  if (place) {
    const w = W - 2 * margin, h = H - 2 * margin;
    const sides: [string, boolean, number, (k: number) => number][] = [
      ["left", place.left === 0, h, (k) => (k + margin) * W + margin],
      ["right", place.left + w === original.width, h, (k) => (k + margin) * W + margin + w - 1],
      ["top", place.top === 0, w, (k) => margin * W + margin + k],
      ["bottom", place.top + h === original.height, w, (k) => (margin + h - 1) * W + margin + k],
    ];
    for (const [name, touches, n, at] of sides) {
      if (!touches) continue;
      let run = 0, longest = 0;
      for (let k = 0; k < n; k++) { run = alpha(at(k)) > 200 ? run + 1 : 0; longest = Math.max(longest, run); }
      const share = longest / (name === "left" || name === "right" ? original.height : original.width);
      if (share > cutOff) { cutOff = share; cutSide = name; }
    }
  }

  // Grey metal can have the background's colour too, but it fades into its surroundings; a leftover patch ends sharply.
  const left = regions(W, H, (i) => alpha(i) > 200 && like(i, 12));
  const ends = new Float64Array(left.sizes.length), crisp = new Float64Array(left.sizes.length);
  for (let y = 4; y < H - 4; y++) for (let x = 4; x < W - 4; x++) {
    const i = y * W + x, l = left.label[i]!;
    if (!l || left.sizes[l]! < 60) continue;
    for (const step of [1, -1, W, -W]) {
      if (left.label[i + step] === l) continue;
      ends[l]!++;
      const out = i + step * 4;
      if (alpha(out) < 128 || !like(out, 45)) crisp[l]!++;
    }
  }
  const leftovers = left.sizes.filter((s, l) => l > 0 && s >= 60 && s > ends[l]! * 1.5 && crisp[l]! / ends[l]! >= 0.8);

  // A gap that doesn't reach the outside is a mistake only if something other than background was drawn there.
  const gaps = regions(W, H, (i) => alpha(i) < 128);
  const drawn = new Float64Array(gaps.sizes.length);
  if (place) for (let i = 0; i < W * H; i++) {
    const g = gaps.label[i]!;
    if (!g || gaps.atEdge[g]) continue;
    // Outlines and shading along a real gap don't count, only drawing well inside it.
    if ([5, -5, 5 * W, -5 * W].some((step) => gaps.label[i + step] !== g)) continue;
    const x = (i % W) - margin + place.left, y = ((i / W) | 0) - margin + place.top;
    if (x >= 0 && y >= 0 && x < original.width && y < original.height && far(original.data, (y * original.width + x) * original.channels, bg) > 40) drawn[g]!++;
  }
  const erased = [...drawn].filter((n) => n >= 40);

  const bits = regions(W, H, (i) => alpha(i) > 32);
  const main = bits.sizes.indexOf(Math.max(...bits.sizes));
  let pale = 0, loose = 0, specks = 0;
  const near = new Float64Array(bits.sizes.length);
  for (let i = 0; i < W * H; i++) if (bits.label[i] && like(i, 36)) near[bits.label[i]!]!++;
  for (let b = 1; b < bits.sizes.length; b++) {
    if (b === main || bits.sizes[b]! < 6) continue;
    if (near[b]! / bits.sizes[b]! > 0.6) pale++;
    else if (bits.sizes[b]! < area * 0.0004) specks++;
    else loose++;
  }

  let rim = 0, light = 0;
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    if (alpha(i) < 160 || !(alpha(i - 1) < 32 || alpha(i + 1) < 32 || alpha(i - W) < 32 || alpha(i + W) < 32)) continue;
    rim++;
    if (like(i, 28)) light++;
  }
  const share = (n: number) => n / area;
  return {
    cutOff, cutSide,
    leftover: share(leftovers.reduce((a, b) => a + b, 0)), biggestLeftover: share(Math.max(0, ...leftovers)),
    erased: share(erased.reduce((a, b) => a + b, 0)), biggestErased: share(Math.max(0, ...erased)),
    specks, pale, loose, halo: rim ? light / rim : 0,
  };
}
