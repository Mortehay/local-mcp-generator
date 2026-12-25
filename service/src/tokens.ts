import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { UserError } from "./forge.js";
import { log } from "./log.js";

/** mcp: everything, MCP included. web: the web page, its API and files only. */
export const TOKEN_ACCESS = ["mcp", "web"] as const;
export type TokenAccess = (typeof TOKEN_ACCESS)[number];

/** One person's token. Only its hash is kept, so the token itself can be shown just once. */
interface StoredToken {
  id: string;
  name: string;
  access: TokenAccess;
  hash: string;
  /** The last 4 characters, to tell tokens apart. */
  ending: string;
  createdAt: string;
  lastUsedAt?: string;
}
export interface Holder { name?: string; access: TokenAccess }
export interface Issued { id: string; name: string; access: TokenAccess; token: string }

const SAVE_USE_MS = 60_000;

export function digest(s: string): Buffer {
  return createHash("sha256").update(s).digest();
}

/** The main token from .env, and one token per person made in the admin panel (tokens.json). */
export class Tokens {
  private list: StoredToken[] = [];
  private writing: Promise<unknown> = Promise.resolve();
  private savedAt = 0;
  private readonly main: Buffer;
  private readonly file: string;

  constructor(mainToken: string, dataDir: string) {
    this.main = digest(mainToken);
    this.file = path.join(dataDir, "tokens.json");
  }

  async start(): Promise<void> {
    const text = await fs.readFile(this.file, "utf8").catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return undefined; throw e; });
    if (text) this.list = JSON.parse(text) as StoredToken[];
  }

  async stop(): Promise<void> {
    await this.save();
  }

  /** Whose token an Authorization header carries; undefined when it is missing, wrong or revoked. */
  holder(header: string | undefined): Holder | undefined {
    const given = /^Bearer\s+(\S+)$/i.exec(header ?? "")?.[1];
    if (!given) return undefined;
    const hash = digest(given);
    if (timingSafeEqual(hash, this.main)) return { access: "mcp" };
    const t = this.list.find((x) => timingSafeEqual(hash, Buffer.from(x.hash, "hex")));
    if (!t) return undefined;
    t.lastUsedAt = new Date().toISOString();
    if (Date.now() - this.savedAt > SAVE_USE_MS) this.save().catch((e) => log("tokens.error", { error: String(e) }));
    return { name: t.name, access: t.access };
  }

  view() {
    return this.list.map(({ hash: _, ...t }) => t);
  }

  async create(rawName: string, access: TokenAccess): Promise<Issued> {
    const name = rawName.trim();
    if (!name) throw new UserError("Give the token a name, such as whose it is.");
    if (this.list.some((t) => t.name.toLowerCase() === name.toLowerCase())) throw new UserError(`${name} already has a token. Make a new one for them in the list, or choose another name.`);
    const { token, ...secret } = newSecret();
    const t: StoredToken = { id: randomUUID(), name, access, ...secret };
    this.list.push(t);
    await this.save();
    log("token.create", { name, access });
    return { id: t.id, name, access, token };
  }

  /** Replaces a person's token; the old one stops working at once. */
  async regenerate(id: string): Promise<Issued> {
    const t = this.find(id);
    const { token, ...secret } = newSecret();
    Object.assign(t, secret, { lastUsedAt: undefined });
    await this.save();
    log("token.regenerate", { name: t.name });
    return { id, name: t.name, access: t.access, token };
  }

  async revoke(id: string): Promise<void> {
    const t = this.find(id);
    this.list = this.list.filter((x) => x !== t);
    await this.save();
    log("token.revoke", { name: t.name });
  }

  nameOf(id: string): string {
    return this.find(id).name;
  }

  private find(id: string): StoredToken {
    const t = this.list.find((x) => x.id === id);
    if (!t) throw new UserError("That token doesn't exist any more. Reload the page.");
    return t;
  }

  private save(): Promise<void> {
    this.savedAt = Date.now();
    const write = async () => {
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(this.list, null, 2) + "\n", { mode: 0o600 });
      await fs.rename(tmp, this.file);
    };
    const done = this.writing.then(write);
    this.writing = done.catch(() => undefined);
    return done;
  }
}

function newSecret() {
  const token = `forge_${randomBytes(32).toString("base64url")}`;
  return { token, hash: digest(token).toString("hex"), ending: token.slice(-4), createdAt: new Date().toISOString() };
}
