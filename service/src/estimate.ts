import type { ModelGroup } from "./engine.js";
import type { Job } from "./jobs.js";
import type { AssetType } from "./names.js";

// Rough seconds on the RTX 3060, from the stage 5 measurements.
const LOAD_SECONDS: Record<ModelGroup, number> = { image: 60, sound: 15, music: 35 };

export function groupOf(type: AssetType): ModelGroup {
  return type === "sound" || type === "music" ? type : "image";
}

/** Seconds of generation for a whole job once its models are loaded. */
export function workSeconds(job: Pick<Job, "type" | "request">): number {
  const r = job.request as { count?: number; transparent?: boolean; places?: unknown[]; seconds?: number };
  const count = r.count ?? 1;
  switch (job.type) {
    // Background removal loads its own model once, then about a second per picture.
    case "image": return count * 10 + (r.transparent ? 5 + count : 0);
    case "map": return count * (20 + 6 * (r.places?.length ?? 0));
    case "sound": return count * 2;
    case "music": return count * (8 + 0.3 * (r.seconds ?? 60));
  }
}

/** Background removal pushes the image model off the card, so the next job loads its models again. */
function groupAfter(job: Pick<Job, "type" | "request">): ModelGroup | undefined {
  return job.type === "image" && (job.request as { transparent?: boolean }).transparent ? undefined : groupOf(job.type);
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
  let group = running ? groupAfter(running) : loaded;
  const cost = (j: Job) => {
    const g = groupOf(j.type);
    const load = g === group ? 0 : LOAD_SECONDS[g];
    group = groupAfter(j);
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
