import type { ModelGroup } from "./engine.js";
import type { Job } from "./jobs.js";
import { ACTION_TEXT, type SpriteAction } from "./sprite-actions.js";

// Rough seconds on the RTX 3060, from the stage 5 measurements.
const LOAD_SECONDS: Record<ModelGroup, number> = { image: 60, sound: 15, music: 35, turn: 130, animate: 120, model: 60, speech: 25 };
// Text models run on the processor: a long prompt about 40 s; a lore entry includes about 2 min to load the big model.
const IMAGINE_SECONDS = 40;
/** Seconds of work for one second of speech. */
const SPEECH_PACE = 1.7;
/** Seconds of drawing for one second of a story show, on the processor. */
const SHOW_PACE = 0.7;
const MODEL_SECONDS: Record<string, number> = { low: 180, game: 200, high: 480, print: 480 };
const LORE_SECONDS: Record<string, number> = { short: 240, medium: 330, long: 450 };

const spriteAction = (job: Pick<Job, "request">) => ACTION_TEXT[(job.request as { action?: SpriteAction }).action ?? "move"];

/** The model family a job needs on the card; lore jobs and reversed sprites need none. */
export function groupOf(job: Pick<Job, "type" | "request">): ModelGroup | undefined {
  const { type } = job;
  if (type === "sprite" && spriteAction(job).reverseOf) return undefined;
  if (type === "sprite") return (job.request as { part?: string }).part === "views" ? "turn" : "animate";
  if (type === "lore" || type === "vision" || type === "show") return undefined;
  return type === "sound" || type === "music" || type === "model" || type === "speech" ? type : "image";
}

/** Seconds a whole job takes once its models are loaded. */
export function workSeconds(job: Pick<Job, "type" | "request">): number {
  const r = job.request as { count?: number; transparent?: boolean; places?: unknown[]; seconds?: number; imagine?: boolean; length?: string; part?: string; directions?: unknown[]; text?: string; picture?: string; detail?: string };
  const count = r.count ?? 1;
  const imagine = r.imagine ? count * IMAGINE_SECONDS : 0;
  switch (job.type) {
    // Background removal runs with the drawing, and adds about two seconds per picture.
    case "image": return imagine + count * (r.transparent ? 12 : 10);
    case "map": return imagine + count * (20 + 6 * (r.places?.length ?? 0));
    case "sound": return imagine + count * 2;
    case "music": return imagine + count * (8 + 0.3 * (r.seconds ?? 60));
    // About 15 characters are said in a second.
    case "speech": return count * (5 + ((r.text?.length ?? 0) / 15) * SPEECH_PACE);
    // From a prompt, the picture is drawn first with the image model.
    case "model": return imagine + (r.picture ? 0 : LOAD_SECONDS.image + count * 10) + count * (MODEL_SECONDS[r.detail ?? "game"] ?? 200);
    // One more view when the front isn't drawn yet; a clip that loops badly is made twice.
    case "sprite":
      if (spriteAction(job).reverseOf) return 5 * (r.directions?.length ?? 1);
      if (spriteAction(job).pose) return LOAD_SECONDS.turn + (r.directions?.length ?? 1) * count * 265;
      return (r.directions?.length ?? 1) * count * (r.part === "views" ? 40 : 225) + (r.part === "views" ? 40 : 0);
    case "vision": return (job.request as { expectSeconds?: number }).expectSeconds ?? 300;
    case "concept": return count * 8;
    case "show": return 5 + (r.seconds ?? 120) * SHOW_PACE;
    case "lore": return LORE_SECONDS[r.length ?? "medium"] ?? 240;
  }
}

/** The family left on the card after a job. Lore jobs leave it as it was. */
function groupAfter(job: Pick<Job, "type" | "request">, before: ModelGroup | undefined): ModelGroup | undefined {
  if (job.type === "vision") return undefined;
  return groupOf(job) ?? before;
}

export interface QueueEstimate {
  /** 1 for the next job to start. */
  position: number;
  jobsAhead: number;
  estimatedStartSeconds: number;
  estimatedFinishSeconds: number;
}

/**
 * Walks the queue in start order, adding each job's work and a model load whenever the family changes.
 * `waiting` must be in the order the queue starts jobs.
 */
export function estimate(
  target: Job, running: Job | undefined, waiting: Job[], loaded: ModelGroup | undefined, now = Date.now(),
): QueueEstimate | { estimatedFinishSeconds: number } | undefined {
  const runLeft = (j: Job) => Math.max(1, workSeconds(j) - (now - Date.parse(j.startedAt ?? j.createdAt)) / 1000);
  if (running && target.id === running.id) return { estimatedFinishSeconds: Math.round(runLeft(running)) };
  const index = waiting.findIndex((j) => j.id === target.id);
  if (index < 0) return undefined;
  let t = running ? runLeft(running) : 0;
  let group = running ? groupAfter(running, loaded) : loaded;
  const cost = (j: Job) => {
    const g = groupOf(j);
    const load = g === undefined || g === group ? 0 : LOAD_SECONDS[g];
    group = groupAfter(j, group);
    return load + workSeconds(j);
  };
  for (const j of waiting.slice(0, index)) t += cost(j);
  const start = t;
  return {
    position: index + 1,
    jobsAhead: index + (running ? 1 : 0),
    estimatedStartSeconds: Math.round(start),
    estimatedFinishSeconds: Math.round(start + cost(target)),
  };
}

/** How long a client should wait before asking about the job again. */
export function checkAgainSeconds(finishSeconds: number): number {
  return Math.min(60, Math.max(3, Math.round(finishSeconds / 3)));
}
