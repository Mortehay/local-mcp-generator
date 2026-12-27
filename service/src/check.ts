import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { decode } from "./audio.js";
import { audioFacts } from "./check-audio.js";
import { backdrop, cutoutFacts, rawPixels } from "./check-image.js";
import { type CheckRules, type Code, CODES, reaches, type Rules } from "./check-rules.js";
import type { AssetRecord, Library } from "./library.js";
import { log } from "./log.js";
import { ASSET_TYPES, type AssetType } from "./names.js";

export type Verdict = "ok" | "warn" | "bad";
export interface Problem { code: string; detail: string }

/** What measuring a finished version found. It is advice: nothing is approved, rejected or remade because of it. */
export interface Check {
  verdict: Verdict;
  /** Why, in plain words, also when nothing is wrong. */
  summary: string;
  problems: Problem[];
  checkedAt: string;
}

/** Short enough for long lists: a passing version is only its verdict. */
export type BriefCheck = Pick<Check, "verdict" | "problems">;
export const brief = (c?: Check): BriefCheck | undefined => c && { verdict: c.verdict, problems: c.problems };

/** What was measured for a rule: the number its limits apply to, and other words its text can use. */
type Reading = { value: number } & Record<string, number | string>;
/** Kept in check.json. Verdicts are worked out from it, so new rules apply without measuring again. */
export interface Measured {
  /** Which edition of the measuring code made it; older ones are measured again at start. */
  edition: number;
  checkedAt: string;
  readings: Partial<Record<Code, Reading>>;
  /** What was left out, and why. */
  notes: string[];
}

const EDITION = 1;
const CHECKED = new Set<string>(["image", "map", "sound", "music", "speech", "mix"]);
/** Kinds that are one whole subject on a plain background; the others may fill the picture on purpose. */
const SUBJECTS = new Set(["character", "creature", "prop", "vehicle", "icon"]);

const shown = (v: number | string) => typeof v === "string" ? v : String(Math.abs(v) < 10 ? Number(v.toPrecision(2)) : Math.round(v));
const fill = (text: string, r: Reading) => text.replace(/\{(\w+)\}/g, (all, word: string) => (word in r ? shown(r[word]!) : all));

export function judge(m: Measured, rules: Rules): Check {
  const problems: Problem[] = [], good: string[] = [];
  let verdict: Verdict = "ok";
  for (const code of CODES) {
    const reading = m.readings[code], rule = rules[code];
    if (!reading || !rule.on) continue;
    const bad = reaches(code, reading.value, rule.bad);
    if (bad || reaches(code, reading.value, rule.warn)) {
      problems.push({ code, detail: fill(rule.text, reading) });
      verdict = bad ? "bad" : verdict === "bad" ? "bad" : "warn";
    } else if (rule.passed) good.push(fill(rule.passed, reading));
  }
  const summary = problems.length ? problems.map((p) => p.detail).join(" ") : `No problems found: ${[...good, ...m.notes].join(", ") || "nothing was measured"}.`;
  return { verdict, summary, problems, checkedAt: m.checkedAt };
}

type Found = Pick<Measured, "readings" | "notes">;

async function picture(record: AssetRecord, dir: string): Promise<Found> {
  const file = path.join(dir, "original.png");
  const original = await rawPixels(file, false);
  const { channels } = await sharp(file).removeAlpha().stats();
  const readings: Found["readings"] = { blank: { value: Math.max(...channels.map((c) => c.stdev)) } };
  if (record.size) {
    const size = `${original.width}×${original.height}`, wanted = `${record.size.width}×${record.size.height}`;
    readings.wrong_size = { value: size === wanted ? 0 : 1, size, wanted };
  }
  if (!record.files.includes("transparent.png")) return { readings, notes: [] };
  if (!SUBJECTS.has(record.kind)) return { readings, notes: [`a ${record.kind} may reach the edges, so its cutout was not judged`] };

  const cut = await rawPixels(path.join(dir, "transparent.png"), true);
  let solid = 0;
  for (let i = 3; i < cut.data.length; i += 4) if (cut.data[i]! > 200) solid++;
  const kept = (solid / (original.width * original.height)) * 100;
  readings.background_kept = { value: kept };
  // With the whole background still there, the other cutout measurements mean nothing.
  if (kept >= 97) return { readings, notes: [] };
  const f = cutoutFacts(cut, original);
  readings.cut_off = { value: f.cutOff * 100, side: f.cutSide };
  readings.loose_bits = { value: f.specks + f.loose };
  if (backdrop(original).share < 0.6) return { readings, notes: ["the background isn't plain, so leftovers of it were not looked for"] };
  readings.background_left = { value: f.leftover * 100 };
  readings.drawing_erased = { value: f.biggestErased * 100 };
  readings.pale_specks = { value: f.pale };
  readings.halo = { value: f.halo * 100 };
  return { readings, notes: [] };
}

async function audio(record: AssetRecord, dir: string): Promise<Found> {
  const a = record.audio!;
  const final = await decode(await fs.readFile(path.join(dir, "final.webm")), a.sampleRate, a.channels);
  // Mixing the master down to one channel would hide its clipping.
  const master = await decode(await fs.readFile(path.join(dir, "original.flac")), a.sampleRate, 2);
  const f = audioFacts(final, master), effect = record.type === "sound" && !a.loop;
  const readings: Found["readings"] = { silent: { value: f.loudest } };
  if (a.requestedSeconds) readings[effect ? "too_short_effect" : "too_short"] = { value: (f.seconds / a.requestedSeconds) * 100, seconds: f.seconds, wanted: a.requestedSeconds };
  if (f.loudest < -60) return { readings, notes: [] };
  readings.quiet = { value: f.loudest };
  readings.peaks_over = { value: Math.max(0, a.truePeakDb) };
  readings.clipped = { value: f.clipped.peakDb > -0.5 ? f.clipped.perSecond : 0 };
  if (a.loop) {
    readings.loop_click = { value: f.seamJump };
    if (record.type === "sound") readings.loop_step = { value: Math.abs(f.seamLevel) };
    readings.loop_gap = { value: f.lead + f.tail };
    return { readings, notes: [] };
  }
  readings.late_start = { value: f.lead };
  readings.abrupt_end = { value: f.end };
  readings.silent_end = { value: f.tail };
  // A reader pauses on purpose.
  if (record.type === "speech") return { readings, notes: ["whether every word was said was not checked"] };
  if (record.type === "mix") return { readings, notes: [] };
  readings.silent_gap = { value: f.gap };
  if (effect) readings.thin = { value: f.busy * 100 };
  return { readings, notes: [] };
}

export async function measureVersion(record: AssetRecord, dir: string): Promise<Measured> {
  return { edition: EDITION, checkedAt: new Date().toISOString(), ...await (record.audio ? audio(record, dir) : picture(record, dir)) };
}

/** Measures finished versions and keeps the numbers in check.json beside the version's record. */
export class Checker {
  private measured = new Map<string, Measured>();
  private running = new Map<string, Promise<Measured>>();
  private stopping = false;
  private catchingUp: Promise<void> = Promise.resolve();

  constructor(private library: Library, readonly rules: CheckRules) {}

  static covers(type: string): boolean { return CHECKED.has(type); }

  of(name: string, version: string): Check | undefined {
    const m = this.measured.get(`${name}@${version}`);
    return m && judge(m, this.rules.current);
  }

  /** How many versions there are of each verdict under the rules in use. */
  totals(): Record<Verdict, number> {
    const n = { ok: 0, warn: 0, bad: 0 };
    for (const m of this.measured.values()) n[judge(m, this.rules.current).verdict]++;
    return n;
  }

  /** Reads the results so far, then measures versions without one in the background. */
  async start(): Promise<void> {
    const missing: AssetRecord[] = [];
    for (const type of ASSET_TYPES.filter((t) => CHECKED.has(t)) as AssetType[]) for (const r of await this.library.list({ type })) {
      const saved = await this.load(r.name, r.version);
      if (saved?.edition === EDITION) this.measured.set(`${r.name}@${r.version}`, saved);
      else missing.push(r);
    }
    this.catchingUp = (async () => {
      let failed = 0;
      for (const r of missing) {
        if (this.stopping) return;
        await this.run(r.name, r.version).catch((e) => { failed++; log("check.error", { asset: `${r.name}@${r.version}`, error: String(e) }); });
        await new Promise((done) => setTimeout(done, 20));
      }
      if (missing.length) log("check.caught-up", { checked: missing.length - failed, failed });
    })();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    await this.catchingUp;
    await Promise.allSettled(this.running.values());
  }

  /** What is known about a version, measuring it when nothing is yet. */
  async run(name: string, version: string): Promise<Check> {
    return judge(await this.numbers(name, version), this.rules.current);
  }

  private async numbers(name: string, version: string): Promise<Measured> {
    const id = `${name}@${version}`;
    const known = this.measured.get(id) ?? this.running.get(id);
    if (known) return known;
    const work = this.measure(name, version).then((c) => { this.measured.set(id, c); return c; }).finally(() => this.running.delete(id));
    this.running.set(id, work);
    return work;
  }

  /** For a version just made: a check that can't be done is logged and never fails the job. */
  async after(label: string): Promise<void> {
    const [name, version] = label.split("@") as [string, string];
    await this.run(name, version).catch((e) => log("check.error", { asset: label, error: String(e) }));
  }

  private async load(name: string, version: string): Promise<Measured | undefined> {
    const { dir } = await this.library.dir(name, version);
    return fs.readFile(path.join(dir, "check.json"), "utf8").then((t) => JSON.parse(t) as Measured).catch(() => undefined);
  }

  private async measure(name: string, version: string): Promise<Measured> {
    const { record, dir } = await this.library.record(name, version);
    const result = await measureVersion(record, dir);
    const file = path.join(dir, "check.json");
    await fs.writeFile(`${file}.tmp`, JSON.stringify(result, null, 2));
    await fs.rename(`${file}.tmp`, file);
    return result;
  }
}
