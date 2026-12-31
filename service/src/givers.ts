import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { Job } from "./jobs.js";

/** Everybody who isn't listed. */
export const OTHERS = "others";

const Id = z.string().max(40).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "use lower-case letters, digits and single dashes, like space-game");

export const GiverId = z.object({ giver: Id.describe(`The task giver's id from queue_givers, or "${OTHERS}" for everybody not listed`) });
export const GiverInput = z.object({
  giver: Id.refine((id) => id !== OTHERS, `"${OTHERS}" always means everybody not listed`).describe("Short id of the task giver, e.g. space-game. An existing one is replaced"),
  title: z.string().trim().min(1).max(60).optional().describe("Its name for people, e.g. Space Game"),
  names: z.array(z.string().max(64).regex(/^[a-z0-9][a-z0-9-]*$/, "use the start of asset names, like sg-")).max(20).default([])
    .describe("Its jobs are those whose asset or sprite set name starts with one of these, e.g. sg-"),
  people: z.array(z.string().trim().min(1).max(60)).max(20).default([]).describe("Or those asked for with the personal token of one of these people, by the token's name"),
}).refine((g) => g.names.length + g.people.length > 0, "give names or people, so its jobs can be recognised");
export type GiverInput = z.infer<typeof GiverInput>;

export interface Giver { id: string; title: string; names: string[]; people: string[]; pausedAt?: string }

const Saved = z.object({
  givers: z.array(z.object({ id: Id, title: z.string(), names: z.array(z.string()), people: z.array(z.string()), pausedAt: z.string().optional() })),
  othersPausedAt: z.string().optional(),
});

export class GiverNotFound extends Error {}

/** Who gives the service work, and whose work is on hold. Kept in data/givers.json. */
export class Givers {
  private givers: Giver[] = [];
  private others: Giver = { id: OTHERS, title: "Everybody else", names: [], people: [] };

  constructor(private file: string) {}

  async start(): Promise<void> {
    const text = await fs.readFile(this.file, "utf8").catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return undefined; throw e; });
    if (text === undefined) return;
    try {
      const saved = Saved.parse(JSON.parse(text));
      this.givers = saved.givers;
      this.others.pausedAt = saved.othersPausedAt;
    } catch (e) {
      throw new Error(`${this.file} can't be read, so it isn't known whose jobs are paused. Mend or remove it. ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  list(): Giver[] { return [...this.givers, this.others]; }

  get(id: string): Giver {
    const found = this.list().find((g) => g.id === id);
    if (!found) throw new GiverNotFound(`No task giver "${id}". There are: ${this.list().map((g) => g.id).join(", ")}.`);
    return found;
  }

  /** A token says more than a name, and a longer name start more than a shorter one. */
  of(job: Pick<Job, "request" | "user">): Giver {
    const user = job.user?.toLowerCase(), name = String(job.request.name ?? "");
    const byToken = user && this.givers.find((g) => g.people.some((p) => p.toLowerCase() === user));
    if (byToken) return byToken;
    const fit = (g: Giver) => Math.max(0, ...g.names.filter((n) => name.startsWith(n)).map((n) => n.length));
    return this.givers.filter(fit).sort((a, b) => fit(b) - fit(a))[0] ?? this.others;
  }

  /** The giver whose pause holds this job. Card leases are never held: another service is waiting on the line for them. */
  holding(job: Pick<Job, "type" | "request" | "user">): Giver | undefined {
    const giver = this.of(job);
    return giver.pausedAt && job.type !== "vision" ? giver : undefined;
  }

  private changing: Promise<void> = Promise.resolve();

  /** Makes one change after another, so two at once can't undo each other. */
  private change(edit: () => { givers: Giver[]; othersPausedAt?: string }): Promise<void> {
    const run = async () => {
      const next = edit();
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      await fs.writeFile(`${this.file}.tmp`, JSON.stringify(next, null, 2));
      await fs.rename(`${this.file}.tmp`, this.file);
      this.givers = next.givers;
      this.others = { ...this.others, pausedAt: next.othersPausedAt };
    };
    const done = this.changing.then(run);
    this.changing = done.catch(() => undefined);
    return done;
  }

  set({ giver: id, title, names, people }: GiverInput): Promise<void> {
    return this.change(() => {
      const old = this.givers.find((g) => g.id === id);
      const next: Giver = { id, title: title ?? old?.title ?? id, names, people, pausedAt: old?.pausedAt };
      return { givers: old ? this.givers.map((g) => (g === old ? next : g)) : [...this.givers, next], othersPausedAt: this.others.pausedAt };
    });
  }

  remove(id: string): Promise<void> {
    return this.change(() => {
      if (id === OTHERS) throw new GiverNotFound(`"${OTHERS}" can't be removed.`);
      this.get(id);
      return { givers: this.givers.filter((g) => g.id !== id), othersPausedAt: this.others.pausedAt };
    });
  }

  pause(id: string, on: boolean): Promise<void> {
    return this.change(() => {
      const { pausedAt: since } = this.get(id), pausedAt = on ? since ?? new Date().toISOString() : undefined;
      return { givers: this.givers.map((g) => (g.id === id ? { ...g, pausedAt } : g)), othersPausedAt: id === OTHERS ? pausedAt : this.others.pausedAt };
    });
  }
}
