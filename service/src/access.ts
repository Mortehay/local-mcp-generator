import dns from "node:dns/promises";
import fs from "node:fs/promises";
import { isIP } from "node:net";
import path from "node:path";
import { type Config, isPrivateAddress } from "./config.js";
import { UserError } from "./forge.js";
import { log } from "./log.js";

/**
 * mcp: computers allowed everything, MCP included. web: computers allowed the web page only.
 * hostnames: names the service itself may be reached by, checked in the Host and Origin headers.
 */
export const LISTS = ["mcp", "web", "hostnames"] as const;
export type ListName = (typeof LISTS)[number];

export interface AccessEntry { value: string; note: string; addedAt: string }
type Stored = Record<ListName, AccessEntry[]>;
export type Resolver = (name: string) => Promise<string[]>;

const LABEL = "[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?";
const HOSTNAME_RE = new RegExp(`^(?=.{1,253}$)${LABEL}(\\.${LABEL})*$`);
const REFRESH_MS = 60_000;

export const systemResolver: Resolver = async (name) => (await dns.lookup(name, { all: true })).map((a) => a.address);

/** Normalizes an IP or computer name; throws a plain message when it is neither. */
export function parseEntry(raw: string): { value: string; kind: "ip" | "name" } {
  const v = raw.trim().toLowerCase().replace(/\.$/, "");
  if (isIP(v)) {
    if (!isPrivateAddress(v)) throw new UserError(`${v} is not a home-network address. Only home-network computers can be allowed.`);
    return { value: v, kind: "ip" };
  }
  if (!HOSTNAME_RE.test(v) || /^[0-9.]+$/.test(v)) {
    throw new UserError(`"${raw.trim()}" is neither an IP address nor a computer name like game-pc.lan.`);
  }
  return { value: v, kind: "name" };
}

/**
 * Who may reach the service. The .env lists are a fixed base; entries added in the admin panel
 * are kept in access.json and apply at once. Names are looked up every minute and allow only
 * the home-network addresses they point to.
 */
export class Access {
  private stored: Stored = { mcp: [], web: [], hostnames: [] };
  private resolved = new Map<string, { addresses: string[]; error?: string }>();
  private mcpIps = new Set<string>();
  private webIps = new Set<string>();
  private timer?: NodeJS.Timeout;
  private listeners: (() => void)[] = [];
  private readonly file: string;

  constructor(private config: Pick<Config, "host" | "receivers" | "webReceivers" | "dataDir">, private resolve: Resolver = systemResolver) {
    this.file = path.join(config.dataDir, "access.json");
  }

  async start(): Promise<void> {
    const text = await fs.readFile(this.file, "utf8").catch(() => undefined);
    if (text) {
      const data = JSON.parse(text) as Partial<Stored>;
      for (const l of LISTS) this.stored[l] = (data[l] ?? []).filter((e) => typeof e?.value === "string");
    }
    await this.refresh();
    this.timer = setInterval(() => void this.refresh(), REFRESH_MS);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  /** Called after every change, so the Host and Origin checks can be rebuilt. */
  onChange(fn: () => void): void {
    this.listeners.push(fn);
  }

  /** Addresses that count as this computer: they may open the admin panel. */
  isThisComputer(ip: string): boolean {
    return ip === "127.0.0.1" || ip === "::1" || ip === this.config.host;
  }

  allowed(ip: string, pathname: string): boolean {
    return (pathname === "/mcp" || pathname.startsWith("/mcp/") ? this.mcpIps : this.webIps).has(ip);
  }

  /** Host names the service answers to: its own address, localhost, and names added in the panel. */
  hostnames(): string[] {
    return [this.config.host, "localhost", "127.0.0.1", ...this.stored.hostnames.map((e) => e.value)];
  }

  async refresh(): Promise<void> {
    const names = new Set([...this.stored.mcp, ...this.stored.web].map((e) => e.value).filter((v) => !isIP(v)));
    const next = new Map<string, { addresses: string[]; error?: string }>();
    await Promise.all([...names].map(async (name) => {
      try {
        const all = [...new Set((await this.resolve(name)).map((a) => a.replace(/^::ffff:/, "")))];
        const home = all.filter(isPrivateAddress);
        const error = all.length && !home.length ? `points only to public addresses (${all.join(", ")}), which are never allowed` : undefined;
        next.set(name, { addresses: home, error });
      } catch {
        next.set(name, { addresses: [], error: "can't be found; check the name, or that your router's DNS knows it" });
      }
    }));
    this.resolved = next;
    this.rebuild();
  }

  private rebuild(): void {
    const expand = (values: string[]) => values.flatMap((v) => (isIP(v) ? [v] : this.resolved.get(v)?.addresses ?? []));
    const base = ["127.0.0.1", "::1", this.config.host];
    this.mcpIps = new Set([...base, ...this.config.receivers, ...expand(this.stored.mcp.map((e) => e.value))]);
    this.webIps = new Set([...this.mcpIps, ...this.config.webReceivers, ...expand(this.stored.web.map((e) => e.value))]);
    for (const fn of this.listeners) fn();
  }

  view() {
    const fromEnv = (list: ListName) => (list === "mcp" ? this.config.receivers : list === "web" ? this.config.webReceivers : []);
    const row = (list: ListName, value: string, source: "built-in" | ".env" | "panel", e?: AccessEntry) => {
      const r = list === "hostnames" || isIP(value) ? undefined : this.resolved.get(value);
      const addresses = list === "hostnames" ? [] : isIP(value) ? [value] : r?.addresses ?? [];
      // This computer and loopback never pass the firewall, so they need no rule.
      const firewall = source === "built-in" ? [] : addresses.filter((ip) => !this.isThisComputer(ip) && !ip.startsWith("127."));
      return { value, source, note: e?.note ?? "", addedAt: e?.addedAt, addresses, firewall, error: r?.error };
    };
    const out = {} as Record<ListName, ReturnType<typeof row>[]>;
    for (const list of LISTS) {
      out[list] = [
        ...(list === "mcp" ? ["127.0.0.1", "::1", this.config.host].map((v) => row(list, v, "built-in")) : []),
        ...(list === "hostnames" ? [this.config.host, "localhost", "127.0.0.1"].map((v) => row(list, v, "built-in")) : []),
        ...fromEnv(list).map((v) => row(list, v, ".env")),
        ...this.stored[list].map((e) => row(list, e.value, "panel", e)),
      ];
    }
    return out;
  }

  async add(list: ListName, raw: string, note: string): Promise<void> {
    const { value } = parseEntry(raw);
    if (this.view()[list].some((r) => r.value === value)) throw new UserError(`${value} is already in this list.`);
    this.stored[list].push({ value, note: note.trim().slice(0, 200), addedAt: new Date().toISOString() });
    await this.save();
    log("access.add", { list, value });
    await this.refresh();
  }

  async remove(list: ListName, raw: string): Promise<void> {
    const value = raw.trim().toLowerCase();
    const before = this.stored[list].length;
    this.stored[list] = this.stored[list].filter((e) => e.value !== value);
    if (this.stored[list].length === before) {
      const fixed = this.view()[list].some((r) => r.value === value);
      throw new UserError(fixed ? `${value} comes from .env or is built in; change it in .env and run make forge-restart.` : `${value} is not in this list.`);
    }
    await this.save();
    log("access.remove", { list, value });
    await this.refresh();
  }

  private async save(): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(this.stored, null, 2) + "\n", { mode: 0o600 });
    await fs.rename(tmp, this.file);
  }
}
