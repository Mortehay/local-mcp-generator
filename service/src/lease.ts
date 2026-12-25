import { z } from "zod";
import type { Engine } from "./engine.js";
import type { JobContext } from "./jobs.js";

/** Another service on this computer asks for the graphics card for a while. */
export const LeaseRequest = z.object({
  name: z.string().min(1).max(80).describe("What it is for, shown in the queue"),
  expectSeconds: z.number().int().min(1).max(4 * 3600).default(300).describe("A guess, for the queue's estimates"),
  maxMinutes: z.number().int().min(1).max(240).default(30).describe("The card is taken back after this long"),
});
export type LeaseRequest = z.infer<typeof LeaseRequest>;

/** Who holds the card now. The holder sends a beat every few seconds, so a crash can't block the queue. */
export class Leases {
  private beats = new Map<string, number>();
  private released = new Set<string>();

  constructor(private silenceMs: number, private pollMs = 250) {}

  beat(id: string): void {
    if (this.beats.has(id)) this.beats.set(id, Date.now());
  }

  /** Also works before the lease starts; it then ends at once. */
  release(id: string): void {
    this.released.add(id);
  }

  /** Waits until the holder releases the card or goes silent. */
  async hold(id: string, signal: AbortSignal): Promise<"released" | "silent"> {
    this.beats.set(id, Date.now());
    try {
      for (;;) {
        signal.throwIfAborted();
        if (this.released.has(id)) return "released";
        if (Date.now() - this.beats.get(id)! > this.silenceMs) return "silent";
        await new Promise((r) => setTimeout(r, this.pollMs));
      }
    } finally {
      this.beats.delete(id);
      this.released.delete(id);
    }
  }
}

export function leaseRunner(engine: Engine, leases: Leases) {
  return async (ctx: JobContext): Promise<void> => {
    const r = LeaseRequest.parse(ctx.job.request);
    const end = await ctx.step("hold", async (signal) => {
      await engine.unload();
      await ctx.setState("running", `${r.name} is using the card`);
      return leases.hold(ctx.job.id, signal);
    });
    if (end === "silent") throw new Error("The service that held the card stopped answering, so the card was given to the next job.");
    await ctx.progress(1, "card given back");
  };
}
