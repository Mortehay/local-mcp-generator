import fs from "node:fs/promises";
import path from "node:path";
import type { OutputFile } from "./comfy.js";
import type { Job } from "./jobs.js";
import { log } from "./log.js";
import type { Graph } from "./workflows.js";

/** One ComfyUI run, as written to the usage log. */
export interface UsageRun {
  /** When the run was sent to ComfyUI. */
  at: string;
  jobId: string;
  /** ComfyUI's id for the run. */
  promptId?: string;
  /** The model that does the work, by its plain name. */
  model: string;
  files: string[];
  seconds: number;
  /** A model this run needs was not on the card after the previous run, so it had to load. */
  cold: boolean;
  ok: boolean;
  images?: number;
  audioSeconds?: number;
  /** 3D models; the pictures rendered of them are not counted as images. */
  models3d?: number;
  /** Tokens written by the music model's planner: 5 per second of music. */
  audioCodes?: number;
  /** Text models run on the processor; everything else on the graphics card. */
  device?: "processor";
  tokensIn?: number;
  tokensOut?: number;
}

const NAMES: [RegExp, string][] = [
  [/flux-2-klein/i, "FLUX.2 klein 4B"],
  [/birefnet/i, "BiRefNet"],
  [/ace_step/i, "ACE-Step 1.5"],
  [/stable_audio/i, "Stable Audio 3 small SFX"],
  [/qwen_image_edit/i, "Qwen-Image-Edit 2511"],
  [/wan2\.2_i2v/i, "Wan 2.2 14B"],
  [/trellis_2/i, "TRELLIS.2 4B"],
  [/pixal3d/i, "Pixal3D"],
  [/qwen3-tts/i, "Qwen3-TTS 1.7B"],
];
/** The first folder with a match wins, so a run that also cuts out the background is named after what drew it. */
const MAIN_DIRS = ["diffusion_models/", "checkpoints/", "background_removal/"];

export function mainModel(files: string[]): string {
  const main = MAIN_DIRS.flatMap((d) => files.filter((f) => f.startsWith(d)))[0] ?? files[0];
  if (!main) return "unknown";
  return NAMES.find(([re]) => re.test(main))?.[1] ?? path.basename(main).replace(/\.safetensors$/, "");
}

/** What a run made, read from the graph that was sent and the files that came back. */
export function runOutputs(graph: Graph, files: OutputFile[]): Pick<UsageRun, "images" | "audioSeconds" | "audioCodes" | "models3d"> {
  const out: Pick<UsageRun, "images" | "audioSeconds" | "audioCodes" | "models3d"> = {};
  const pictures = files.filter((f) => /\.(png|webp|jpe?g)$/i.test(f.filename));
  // A cutout made in the same run is not another picture.
  const images = pictures.filter((f) => !/-cut_/.test(f.filename)).length || pictures.length;
  const models3d = files.filter((f) => /\.glb$/i.test(f.filename)).length;
  if (models3d) out.models3d = models3d;
  else if (images) out.images = images;
  for (const n of Object.values(graph)) {
    const batch = Number(n.inputs.batch_size ?? 1) || 1;
    if (n.class_type === "EmptyLatentAudio" || n.class_type === "EmptyAceStep1.5LatentAudio") {
      out.audioSeconds = (out.audioSeconds ?? 0) + Number(n.inputs.seconds) * batch;
    }
    if (n.class_type === "TextEncodeAceStepAudio1.5" && n.inputs.generate_audio_codes) {
      out.audioCodes = (out.audioCodes ?? 0) + Math.ceil(Number(n.inputs.duration)) * 5;
    }
  }
  return out;
}

/** Append-only log of runs, one JSON object per line, kept in memory once read. */
export class UsageLog {
  private runs?: UsageRun[];

  constructor(private file: string) {}

  async add(run: UsageRun): Promise<void> {
    try {
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      await fs.appendFile(this.file, JSON.stringify(run) + "\n");
      this.runs?.push(run);
    } catch (e) {
      log("usage.error", { error: e instanceof Error ? e.message : String(e) });
    }
  }

  async all(): Promise<UsageRun[]> {
    if (!this.runs) {
      const text = await fs.readFile(this.file, "utf8").catch(() => "");
      this.runs = [];
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        try { this.runs.push(JSON.parse(line) as UsageRun); } catch { /* a line cut short by a crash */ }
      }
    }
    return this.runs;
  }
}

const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined);

/**
 * Totals per model, per client and per day for runs and jobs since `since`.
 * `tzOffsetMinutes` is the browser's Date.getTimezoneOffset(), so days match the viewer's calendar.
 */
export function summarize(runs: UsageRun[], jobs: Job[], since: number | undefined, tzOffsetMinutes = 0) {
  const inRange = (iso: string) => since === undefined || Date.parse(iso) >= since;
  const rs = runs.filter((r) => inRange(r.at));
  const js = jobs.filter((j) => inRange(j.createdAt));

  const models = new Map<string, UsageRun[]>();
  for (const r of rs) models.set(r.model, [...(models.get(r.model) ?? []), r]);
  const modelRows = [...models].map(([model, list]) => {
    const ok = list.filter((r) => r.ok);
    const warm = mean(ok.filter((r) => !r.cold).map((r) => r.seconds));
    const cold = mean(ok.filter((r) => r.cold).map((r) => r.seconds));
    const sum = (k: "images" | "audioSeconds" | "audioCodes" | "models3d" | "tokensIn" | "tokensOut") => list.reduce((a, r) => a + (r.ok ? r[k] ?? 0 : 0), 0);
    return {
      model,
      device: list[0]!.device ?? "card",
      files: [...new Set(list.flatMap((r) => r.files))].sort(),
      runs: list.length,
      failed: list.length - ok.length,
      loads: list.filter((r) => r.cold).length,
      /** Seconds the model worked, on the card or, for text models, the processor. */
      gpuSeconds: round(list.reduce((a, r) => a + r.seconds, 0)),
      averageSeconds: warm === undefined ? undefined : round(warm),
      averageSecondsWithLoad: cold === undefined ? undefined : round(cold),
      loadSeconds: warm !== undefined && cold !== undefined ? round(Math.max(0, cold - warm)) : undefined,
      images: sum("images"),
      audioSeconds: round(sum("audioSeconds")),
      models3d: sum("models3d"),
      audioCodes: sum("audioCodes"),
      tokensIn: sum("tokensIn"),
      tokensOut: sum("tokensOut"),
    };
  }).sort((a, b) => b.gpuSeconds - a.gpuSeconds);

  const card = rs.filter((r) => r.device !== "processor");
  const text = rs.filter((r) => r.device === "processor");
  const gpuByJob = new Map<string, number>();
  for (const r of card) gpuByJob.set(r.jobId, (gpuByJob.get(r.jobId) ?? 0) + r.seconds);
  const clients = new Map<string, Job[]>();
  // Jobs from before the queue recorded addresses have no client.
  const who = (j: Job) => j.client ?? "not recorded";
  for (const j of js) clients.set(who(j), [...(clients.get(who(j)) ?? []), j]);
  const clientRows = [...clients].map(([client, list]) => {
    const waits = list.filter((j) => j.startedAt).map((j) => (Date.parse(j.startedAt!) - Date.parse(j.createdAt)) / 1000);
    return {
      client,
      jobs: list.length,
      done: list.filter((j) => j.state === "done").length,
      failed: list.filter((j) => j.state === "failed").length,
      cancelled: list.filter((j) => j.state === "cancelled").length,
      versions: list.reduce((a, j) => a + j.versions.length, 0),
      // Undefined when none of these jobs ran after the usage log started.
      gpuSeconds: list.some((j) => gpuByJob.has(j.id)) ? round(list.reduce((a, j) => a + (gpuByJob.get(j.id) ?? 0), 0)) : undefined,
      averageWaitSeconds: waits.length ? round(mean(waits)!) : undefined,
      longestWaitSeconds: waits.length ? round(Math.max(...waits)) : undefined,
    };
  }).sort((a, b) => b.jobs - a.jobs);

  // "2026-12-24T09" in the viewer's time: its first 10 characters are the day.
  const hourOf = (iso: string) => new Date(Date.parse(iso) - tzOffsetMinutes * 60_000).toISOString().slice(0, 13);
  const days = new Map<string, { day: string; runs: number; gpuSeconds: Record<string, number> }>();
  const hours = new Map<string, { hour: string; runs: number; gpuSeconds: Record<string, number> }>();
  for (const r of card) {
    const hour = hourOf(r.at), day = hour.slice(0, 10);
    if (!days.has(day)) days.set(day, { day, runs: 0, gpuSeconds: {} });
    if (!hours.has(hour)) hours.set(hour, { hour, runs: 0, gpuSeconds: {} });
    for (const e of [days.get(day)!, hours.get(hour)!]) {
      e.runs++;
      e.gpuSeconds[r.model] = round((e.gpuSeconds[r.model] ?? 0) + r.seconds);
    }
  }

  return {
    since: since === undefined ? rs[0]?.at : new Date(since).toISOString(),
    firstRunLogged: runs[0]?.at,
    totals: {
      runs: rs.length,
      failedRuns: rs.filter((r) => !r.ok).length,
      loads: rs.filter((r) => r.cold).length,
      gpuSeconds: round(card.reduce((a, r) => a + r.seconds, 0)),
      textSeconds: round(text.reduce((a, r) => a + r.seconds, 0)),
      tokensIn: text.reduce((a, r) => a + (r.tokensIn ?? 0), 0),
      tokensOut: text.reduce((a, r) => a + (r.tokensOut ?? 0), 0),
      jobs: js.length,
      versions: js.reduce((a, j) => a + j.versions.length, 0),
    },
    models: modelRows,
    clients: clientRows,
    days: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)),
    hours: [...hours.values()].sort((a, b) => a.hour.localeCompare(b.hour)),
  };
}
