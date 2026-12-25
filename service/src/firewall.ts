import fs from "node:fs/promises";
import { isIP } from "node:net";
import path from "node:path";
import { z } from "zod";
import type { Access } from "./access.js";
import { isPrivateAddress } from "./config.js";
import { UserError } from "./forge.js";
import { log } from "./log.js";

/** What each Admin tab switch opens. The root helper holds the same list and refuses anything else. */
export const FIREWALL_RULES = ["forge", "cam", "ssh", "vision"] as const;
export type FirewallRule = (typeof FIREWALL_RULES)[number];

/** none: closed. listed: the computers in the Access lists. network: the whole home network. */
export const MODES = ["none", "listed", "network"] as const;
export type Mode = (typeof MODES)[number];

export const FirewallRequest = z.object({
  enabled: z.boolean(),
  modes: z.object({ forge: z.enum(MODES), cam: z.enum(MODES), ssh: z.enum(MODES), vision: z.enum(MODES) }),
  confirmNoSsh: z.boolean().optional(),
});
export type FirewallRequest = z.infer<typeof FirewallRequest>;

const DEFAULT_MODES: Record<FirewallRule, Mode> = { forge: "listed", cam: "listed", ssh: "network", vision: "none" };

interface Stored { enabled: boolean; modes: Record<FirewallRule, Mode>; rules: Record<FirewallRule, string[]>; savedAt: string }
interface HelperStatus { at: string; state: "applied" | "waiting" | "error"; error: string | null; active: boolean; rules: string[]; ports: Record<string, string[]> }

/**
 * The Admin tab's firewall choices. The service can't change ufw itself: it writes firewall.json,
 * and a root helper installed by make firewall-install applies it and writes firewall-status.json.
 */
export class Firewall {
  private stored?: Stored;
  private readonly file: string;
  private readonly statusFile: string;

  constructor(private config: { dataDir: string; host: string; port: number }, private access: Access) {
    this.file = path.join(config.dataDir, "firewall.json");
    this.statusFile = path.join(config.dataDir, "firewall-status.json");
  }

  async start(): Promise<void> {
    const text = await fs.readFile(this.file, "utf8").catch(() => undefined);
    if (text) this.stored = JSON.parse(text) as Stored;
    // A computer added to or removed from the Access lists changes who "listed" lets in.
    this.access.onChange(() => {
      if (!this.stored || !Object.values(this.stored.modes).includes("listed")) return;
      const rules = this.rulesFor(this.stored.modes);
      if (JSON.stringify(rules) === JSON.stringify(this.stored.rules)) return;
      void this.write({ ...this.stored, rules }).catch((e) => log("firewall.write_failed", { error: String(e) }));
    });
  }

  /** The home network: this computer's address with the last part as 0/24. */
  network(): string | undefined {
    const h = this.config.host;
    return isIP(h) === 4 && isPrivateAddress(h) && !h.startsWith("127.") ? h.replace(/\.\d+$/, ".0/24") : undefined;
  }

  /** Computers in the Access lists, without this computer, which never passes the firewall. */
  listed(): string[] {
    const v = this.access.view();
    return [...new Set([...v.mcp, ...v.web].flatMap((r) => r.firewall))].sort();
  }

  private rulesFor(modes: Record<FirewallRule, Mode>): Record<FirewallRule, string[]> {
    const net = this.network();
    const sources = (m: Mode) => (m === "listed" ? this.listed() : m === "network" && net ? [net] : []);
    return Object.fromEntries(FIREWALL_RULES.map((r) => [r, sources(modes[r])])) as Record<FirewallRule, string[]>;
  }

  async view() {
    const status = await fs.readFile(this.statusFile, "utf8").then((t) => JSON.parse(t) as HelperStatus).catch(() => undefined);
    const modes = this.stored?.modes ?? DEFAULT_MODES;
    return {
      saved: !!this.stored,
      enabled: this.stored?.enabled ?? false,
      modes,
      rules: this.stored?.rules ?? this.rulesFor(modes),
      network: this.network() ?? null,
      listed: this.listed(),
      ports: status?.ports ?? { forge: [`${this.config.port}/tcp`], cam: ["8554/tcp", "8888/tcp"], ssh: ["22/tcp"], vision: ["8766/tcp"] },
      helper: status
        ? { installed: true, state: status.state, error: status.error, active: status.active, appliedAt: status.at, ufwRules: status.rules,
            pending: !!this.stored && Date.parse(status.at) < Date.parse(this.stored.savedAt) }
        : { installed: false },
    };
  }

  async set(r: FirewallRequest): Promise<void> {
    if (r.enabled && r.modes.ssh === "none" && !r.confirmNoSsh) {
      throw new UserError("SSH would be closed to every other computer, so you could only log in at this computer itself. Confirm to go ahead.");
    }
    if (Object.values(r.modes).includes("network") && !this.network()) {
      throw new UserError("The whole home network can't be worked out from FORGE_HOST. Choose the listed computers instead.");
    }
    await this.write({ enabled: r.enabled, modes: r.modes, rules: this.rulesFor(r.modes), savedAt: new Date().toISOString() });
    log("firewall.set", { enabled: r.enabled, modes: r.modes });
  }

  private async write(s: Stored): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(s, null, 2) + "\n", { mode: 0o644 });
    await fs.rename(tmp, this.file);
    this.stored = s;
  }
}
