import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

/** One thing the check looks at: when it speaks up, and the words it uses. */
export interface Rule {
  /** What the number means. For the reader; changes nothing. */
  about: string;
  on: boolean;
  /** The limits for "worth a look" and "clearly wrong"; null means never. */
  warn: number | null;
  bad: number | null;
  /** The explanation when a limit is reached; {value} and the rule's other words in braces are filled in. */
  text: string;
  /** The words used when it is fine; empty to leave it out. */
  passed: string;
}

const rule = (about: string, warn: number | null, bad: number | null, text: string, passed = ""): Rule => ({ about, on: true, warn, bad, text, passed });

export const DEFAULT_RULES = {
  blank: rule("Pictures: how much the colours differ, 0 for one flat colour. Lower is worse.", null, 3, "The picture is one flat colour.", "not blank"),
  wrong_size: rule("Pictures: 1 when the size isn't the one asked for, else 0.", null, 1, "The picture is {size}; {wanted} was asked for.", "{size} pixels as asked"),
  background_kept: rule("Cutouts: percent of the picture still solid after the background was removed.", null, 97, "The background was not removed.", "the background is gone"),
  cut_off: rule("Cutouts: percent of a picture side that the subject runs into.", 2, 15, "The subject is cut off at the {side} edge, along {value}% of that side.", "the whole subject is in the picture"),
  background_left: rule("Cutouts: background-coloured patches still inside, as percent of the subject.", 0.4, 5, "Patches in the background's colour are still inside the subject ({value}% of it), such as in windows or gaps that should be see-through.", "no background left inside it"),
  drawing_erased: rule("Cutouts: the biggest part of the drawing made see-through, as percent of the subject.", 0.1, 5, "Part of the drawing was made see-through by mistake ({value}% of the subject).", "no holes in the drawing"),
  pale_specks: rule("Cutouts: scraps of background left beside the subject.", 1, null, "Scraps of background were left beside the subject ({value})."),
  loose_bits: rule("Cutouts: separate bits of drawing around the subject.", 4, null, "{value} loose bits float around the subject.", "no crumbs around it"),
  halo: rule("Cutouts: percent of the outline with a thin rim in the background's colour.", 2, null, "A thin rim in the background's colour is left along {value}% of the outline.", "a clean outline"),
  silent: rule("Sound and music: level of the loudest tenth of a second, in dB below full (0). Lower is worse.", null, -50, "There is almost nothing to hear."),
  quiet: rule("Sound and music: the same level as in silent.", -28, null, "It is quiet: even its loudest part is at {value} dB, where 0 is full.", "loud enough"),
  too_short: rule("Music and loops: length as percent of the length asked for. Lower is worse.", 85, null, "It lasts {seconds} s; {wanted} s was asked for.", "it lasts {seconds} s of the {wanted} s asked for"),
  too_short_effect: rule("Single sounds: length as percent of the length asked for. They may end early once silence is trimmed. Lower is worse.", 25, null, "It lasts only {seconds} s; {wanted} s was asked for.", "it lasts {seconds} s of the {wanted} s asked for"),
  peaks_over: rule("Sound and music: how far the game file's peaks go over the limit, in dB.", 0.1, null, "The game file's peaks go {value} dB over the limit and may crackle."),
  clipped: rule("Sound and music: how often per second the model's own output hits the ceiling.", 2, null, "The model's own output is distorted: the wave hits the ceiling about {value} times a second.", "no distortion"),
  loop_click: rule("Loops: the jump in the wave at the join, against the steps around it (1 is as big as those).", 1.5, null, "The wave jumps where the loop starts again, which can be heard as a click.", "the loop joins without a jump"),
  loop_step: rule("Sound loops: change in loudness at the join, in dB.", 6, null, "The loudness changes by {value} dB where the loop starts again."),
  loop_gap: rule("Loops: seconds of silence at the join.", 0.3, null, "There are {value} s of silence where the loop starts again."),
  late_start: rule("Single sounds and tracks: seconds of silence at the start.", 0.15, null, "It starts with {value} s of silence.", "it starts at once"),
  abrupt_end: rule("Single sounds and tracks: level just before the end, in dB against the loudest part. Closer to 0 is worse.", -10, null, "It stops while it is still loud, as if cut off.", "it dies away at the end"),
  silent_end: rule("Single sounds and tracks: seconds of silence at the end.", 1.6, null, "The last {value} s are silence."),
  silent_gap: rule("Single sounds and tracks: longest silence in the middle, in seconds.", 0.4, null, "There are {value} s of silence in the middle."),
  thin: rule("Single sounds: percent of the length that is not nearly silent. Lower is worse.", 10, null, "The sound itself fills only {value}% of the length; the rest is nearly silent."),
};
export type Code = keyof typeof DEFAULT_RULES;
export type Rules = Record<Code, Rule>;
export const CODES = Object.keys(DEFAULT_RULES) as Code[];

/** Rules where a small number is the problem. */
const LOW = new Set<Code>(["blank", "silent", "quiet", "too_short", "too_short_effect", "thin"]);
/** The words in braces each rule can fill in, besides {value}. */
const WORDS: Partial<Record<Code, string[]>> = {
  wrong_size: ["size", "wanted"], cut_off: ["side"], too_short: ["seconds", "wanted"], too_short_effect: ["seconds", "wanted"],
};

export const reaches = (code: Code, value: number, limit: number | null) => limit !== null && (LOW.has(code) ? value <= limit : value >= limit);

const limit = z.number().min(-1000).max(1000).nullable();
const ruleInput = (code: Code) => {
  const d = DEFAULT_RULES[code], words = ["value", ...(WORDS[code] ?? [])];
  const wording = z.string().trim().max(400).refine((t) => [...t.matchAll(/\{([^}]*)\}/g)].every((m) => words.includes(m[1]!)),
    `can only use ${words.map((w) => `{${w}}`).join(", ")} in braces`);
  return z.strictObject({
    about: z.string().max(400).default(d.about), on: z.boolean().default(d.on), warn: limit.default(d.warn), bad: limit.default(d.bad),
    text: wording.pipe(z.string().min(1, "can't be empty")).default(d.text), passed: wording.default(d.passed),
  }).refine((r) => r.warn === null || r.bad === null || reaches(code, r.bad, r.warn), LOW.has(code) ? "bad must not be higher than warn" : "bad must not be lower than warn");
};
/** Anything left out keeps its default; unknown names are refused, so a typing mistake can't pass unnoticed. */
export const RulesInput = z.strictObject(Object.fromEntries(CODES.map((c) => [c, ruleInput(c).default(() => ({ ...DEFAULT_RULES[c] }))]))) as unknown as z.ZodType<Rules>;

/** The rules in use: the owner's own from data/check-rules.json, or the defaults when there is no such file. */
export class CheckRules {
  current: Rules = DEFAULT_RULES;
  own = false;
  /** Why the owner's file is not used, when it can't be read. */
  error?: string;

  constructor(private file: string) {}

  async start(): Promise<void> {
    const text = await fs.readFile(this.file, "utf8").catch(() => undefined);
    if (text === undefined) return;
    try {
      this.current = RulesInput.parse(JSON.parse(text));
      this.own = true;
    } catch (e) {
      this.error = `${path.basename(this.file)} can't be used, so the defaults are: ${e instanceof z.ZodError ? z.prettifyError(e) : String(e)}`;
    }
  }

  async save(rules: Rules): Promise<void> {
    await fs.writeFile(`${this.file}.tmp`, JSON.stringify(rules, null, 2));
    await fs.rename(`${this.file}.tmp`, this.file);
    this.current = rules; this.own = true; this.error = undefined;
  }

  async reset(): Promise<void> {
    await fs.rm(this.file, { force: true });
    this.current = DEFAULT_RULES; this.own = false; this.error = undefined;
  }
}
