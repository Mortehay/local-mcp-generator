import sharp from "sharp";

/** The square canvas clips are made on, and where the feet stand on it. */
export const CANVAS = 640;
export const FOOT = { x: 320, y: 580 };
/** How tall and wide a character may stand on the canvas; the rest is room for raised arms and weapons. */
const STAND = { height: 448, width: 540 };
const GREY = { r: 180, g: 180, b: 180 };
const CLEAR = { r: 0, g: 0, b: 0, alpha: 0 };
/** Frames per second of the video model. */
const FPS = 16;

interface Box { left: number; top: number; width: number; height: number; feetX: number }

/** The character's bounds, and the middle of its lowest part. */
async function bounds(rgba: Buffer): Promise<Box> {
  const { data, info } = await sharp(rgba).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true });
  let x0 = info.width, y0 = info.height, x1 = -1, y1 = -1;
  const each = (fn: (x: number, y: number) => void, from = 0) => {
    for (let y = from; y < info.height; y++) for (let x = 0; x < info.width; x++) if (data[y * info.width + x]! > 128) fn(x, y);
  };
  each((x, y) => { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); });
  if (x1 < 0) throw new Error("Background removal left nothing: the character could not be found.");
  let sum = 0, n = 0;
  each((x) => { sum += x; n++; }, Math.round(y1 - (y1 - y0) * 0.12));
  return { left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1, feetX: sum / n };
}

/** The scale that fits a front view on the canvas. A set keeps it, so all its animations come out the same size. */
export async function standScale(cutout: Buffer): Promise<number> {
  const b = await bounds(cutout);
  return Math.min(STAND.height / b.height, STAND.width / b.width);
}

/** The picture a clip starts and ends on: the character on plain grey, feet on the foot point. */
export async function startPicture(cutout: Buffer, scale: number): Promise<Buffer> {
  const b = await bounds(cutout);
  const s = Math.min(scale, CANVAS / b.width, FOOT.y / b.height);
  const width = Math.max(1, Math.floor(b.width * s)), height = Math.max(1, Math.floor(b.height * s));
  const input = await sharp(cutout).extract({ left: b.left, top: b.top, width: b.width, height: b.height }).resize(width, height, { fit: "fill" }).png().toBuffer();
  const left = Math.round(FOOT.x - (b.feetX - b.left) * s);
  return sharp({ create: { width: CANVAS, height: CANVAS, channels: 3, background: GREY } })
    .composite([{ input, left: Math.min(Math.max(0, left), CANVAS - width), top: FOOT.y - height }]).png().toBuffer();
}

/** Vehicle pictures: a square with the middle of the wheels' ground area always on the same point. */
export const VEHICLE = { size: 1024, pivot: { x: 512, y: 768 } };
const VEHICLE_WIDTH = 720;

/**
 * Puts a vehicle on its square. Seen from a corner, a vehicle is equally wide in all four diagonal views, so those are
 * scaled to one width; `scale` is for the straight views, which show only its length or its width.
 */
export async function placeVehicle(cutout: Buffer, diagonal: boolean, scale = 1): Promise<{ png: Buffer; scale: number; cutOff: boolean }> {
  const { data, info } = await sharp(cutout).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true });
  const b = await bounds(cutout);
  // The wheels furthest to the lower left and lower right stand on opposite corners of the ground area.
  let left = { x: 0, y: 0, reach: -Infinity }, right = left;
  for (let y = b.top; y < b.top + b.height; y++) {
    for (let x = b.left; x < b.left + b.width; x++) {
      if (data[y * info.width + x]! <= 128) continue;
      const l = 0.6 * y - 0.8 * x, r = 0.6 * y + 0.8 * x;
      if (l > left.reach) left = { x, y, reach: l };
      if (r > right.reach) right = { x, y, reach: r };
    }
  }
  const s = diagonal ? VEHICLE_WIDTH / b.width : scale;
  const width = Math.max(1, Math.round(b.width * s)), height = Math.max(1, Math.round(b.height * s));
  const at = { x: Math.round(VEHICLE.pivot.x - ((left.x + right.x) / 2 - b.left) * s), y: Math.round(VEHICLE.pivot.y - ((left.y + right.y) / 2 - b.top) * s) };
  const from = { x: Math.max(0, -at.x), y: Math.max(0, -at.y) };
  const seen = { width: Math.min(width, VEHICLE.size - at.x) - from.x, height: Math.min(height, VEHICLE.size - at.y) - from.y };
  const whole = await sharp(cutout).extract({ left: b.left, top: b.top, width: b.width, height: b.height }).resize(width, height, { fit: "fill" }).png().toBuffer();
  const input = await sharp(whole).extract({ left: from.x, top: from.y, ...seen }).png().toBuffer();
  const png = await sharp({ create: { width: VEHICLE.size, height: VEHICLE.size, channels: 4, background: CLEAR } })
    .composite([{ input, left: at.x + from.x, top: at.y + from.y }]).png().toBuffer();
  const atEdge = b.left === 0 || b.top === 0 || b.left + b.width === info.width || b.top + b.height === info.height;
  return { png, scale: s, cutOff: atEdge || seen.width < width || seen.height < height };
}

const LOOK = 48;

/**
 * How much more a drawn vehicle looks like its source picture than like the source mirrored, from -2 to 2.
 * For a view that should point the opposite way, above 0 means the model left it unturned.
 */
export async function unturned(cutout: Buffer, source: Buffer): Promise<number> {
  const look = async (picture: Buffer, trim: number, flop = false) => {
    const subject = await sharp(picture).trim({ threshold: trim }).png().toBuffer();
    return sharp(subject).flop(flop).resize(LOOK, LOOK, { fit: "fill" }).flatten({ background: GREY }).greyscale().blur(1).raw().toBuffer();
  };
  // The source still has its background, with some shade in it.
  const [view, same, mirrored] = await Promise.all([look(cutout, 1), look(source, 40), look(source, 40, true)]);
  return likeness(view, same) - likeness(view, mirrored);
}

function likeness(a: Buffer, b: Buffer): number {
  const mean = (x: Buffer) => x.reduce((s, v) => s + v, 0) / x.length;
  const ma = mean(a), mb = mean(b);
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) {
    const u = a[i]! - ma, v = b[i]! - mb;
    ab += u * v; aa += u * u; bb += v * v;
  }
  return ab / (Math.sqrt(aa * bb) || 1);
}

const SMALL = 80;

/** How much the picture changes between any two frames of a clip. */
export class Motion {
  private constructor(private small: Buffer[]) {}

  static async of(frames: Buffer[]): Promise<Motion> {
    return new Motion(await Promise.all(frames.map((f) => sharp(f).resize(SMALL, SMALL).flatten({ background: GREY }).greyscale().raw().toBuffer())));
  }

  reversed(): Motion { return new Motion([...this.small].reverse()); }

  get length() { return this.small.length; }

  between(i: number, j: number): number {
    const a = this.small[i]!, b = this.small[j]!;
    let t = 0;
    for (let k = 0; k < a.length; k++) t += Math.abs(a[k]! - b[k]!);
    return t / a.length;
  }

  steps(): number[] {
    return this.small.slice(1).map((_, i) => this.between(i, i + 1));
  }
}

export interface Pick {
  frames: number[];
  frameMs: number;
  /** Loops only: the jump where the loop restarts, compared with an ordinary step. Below 1 looks smooth. */
  seam?: number;
}

/** Shorter stretches are half a stride: the legs match, but swapped. */
const MIN_LOOP = 14;

/** The stretch that repeats best, leaving out the still frames a clip begins and ends with. */
export function pickLoop(m: Motion, count: number, pace: number): Pick {
  const steps = m.steps();
  const lively = 0.6 * [...steps].sort((a, b) => a - b)[Math.floor(steps.length * 0.75)]!;
  const first = Math.max(1, steps.findIndex((v) => v > lively) + 1);
  const last = Math.min(m.length - 2, m.length - 1 - [...steps].reverse().findIndex((v) => v > lively));
  let best = { score: Infinity, from: 0, to: m.length - 1 };
  for (let from = first; from < last; from++) {
    for (let to = from + MIN_LOOP; to <= last; to++) {
      const score = (m.between(from - 1, to - 1) + m.between(from, to) + m.between(from + 1, to + 1)) / 3;
      if (score < best.score) best = { score, from, to };
    }
  }
  const { from, to } = best;
  const step = steps.slice(from, to).reduce((a, b) => a + b, 0) / (to - from);
  return {
    frames: Array.from({ length: count }, (_, k) => Math.round(from + (k * (to - from)) / count)),
    frameMs: Math.round((((to - from) / FPS) * 1000 * pace) / count),
    seam: Number.isFinite(best.score) && step > 0 ? Math.round((best.score / step) * 100) / 100 : 99,
  };
}

/** Frames spread evenly over a clip that ends on the picture it started from; the last frame equals the first and is left out. */
export function pickWhole(m: Motion, count: number): Pick {
  const last = m.length - 1, steps = m.steps(), step = steps.reduce((a, b) => a + b, 0) / steps.length;
  return {
    frames: Array.from({ length: count }, (_, k) => Math.round((k * last) / count)),
    frameMs: Math.round(((last / FPS) * 1000) / count),
    seam: step > 0 ? Math.round((m.between(0, last) / step) * 100) / 100 : 0,
  };
}

/** Whether the character touches the edge of any of these pictures, so part of it is probably missing. */
export async function touchesEdge(frames: Buffer[]): Promise<boolean> {
  for (const f of frames) {
    const { data, info: { width, height } } = await sharp(f).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true });
    let n = 0;
    for (let x = 0; x < width; x++) n += Number(data[x]! > 128) + Number(data[(height - 1) * width + x]! > 128);
    for (let y = 0; y < height; y++) n += Number(data[y * width]! > 128) + Number(data[y * width + width - 1]! > 128);
    if (n > 2) return true;
  }
  return false;
}

/**
 * Frames spread over the movement instead of the time, so the still start and end don't use them up.
 * With `stays`, the last one is the pose the clip ends in.
 */
export function pickOnce(m: Motion, count: number, frameMs: number, stays = false): Pick {
  const total = [0];
  for (const s of m.steps()) total.push(total.at(-1)! + s);
  const frames: number[] = [];
  for (let k = 0; k < count; k++) {
    const want = (total.at(-1)! * (k + 0.35)) / (stays ? count - 0.65 : count);
    const at = Math.max(total.findIndex((v) => v >= want - 1e-9), (frames.at(-1) ?? -1) + 1);
    frames.push(Math.min(at, m.length - count + k));
  }
  return { frames, frameMs };
}

/** Cell side for a character of the given height in game pixels. */
export function cellSize(height: number): number {
  return Math.round((height * CANVAS) / STAND.height);
}

export function pivot(cell: number): { x: number; y: number } {
  return { x: Math.round((FOOT.x * cell) / CANVAS), y: Math.round((FOOT.y * cell) / CANVAS) };
}

export function toCell(frame: Buffer, cell: number): Promise<Buffer> {
  return sharp(frame).resize(cell, cell).png({ compressionLevel: 9 }).toBuffer();
}

/** An endless animation for looking at; the game uses the sheet. */
export async function animation(cells: Buffer[], cell: number, frameMs: number): Promise<Buffer> {
  const raw = await Promise.all(cells.map((c) => sharp(c).ensureAlpha().raw().toBuffer()));
  return sharp(Buffer.concat(raw), { raw: { width: cell, height: cell * cells.length, channels: 4, pageHeight: cell } })
    .webp({ quality: 88, loop: 0, delay: cells.map(() => frameMs) }).toBuffer();
}

/** Lays rows out on one transparent picture: single cells, or strips of `columns` cells at most. */
export function packRows(rows: Buffer[][], cell: number, columns = Math.max(...rows.map((r) => r.length))): Promise<Buffer> {
  const width = columns * cell;
  return sharp({ create: { width, height: rows.length * cell, channels: 4, background: CLEAR } })
    .composite(rows.flatMap((r, y) => r.map((input, x) => ({ input, left: x * cell, top: y * cell })))).png({ compressionLevel: 9 }).toBuffer();
}
