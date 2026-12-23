import { createHash, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import path from "node:path";
import { hostHeaderValidation, originValidation, toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { z } from "zod";
import { ComfyJobError, ComfyUnavailable } from "./comfy.js";
import type { Config } from "./config.js";
import { requestClient } from "./client.js";
import { type Forge, UserError } from "./forge.js";
import { MusicRequest, SoundRequest } from "./audio-jobs.js";
import { ImageRequest } from "./image.js";
import { MapRequest } from "./map.js";
import { NameTaken, NotFound } from "./library.js";
import { log } from "./log.js";
import { FILE_RE, NAME_RE, TYPE_DIRS, VERSION_RE, safeJoin } from "./names.js";
import { BadImage, MAX_REFERENCE_BYTES, ReferenceConflict } from "./references.js";
import { createMcpServer } from "./tools.js";

const MIME: Record<string, string> = {
  ".png": "image/png", ".webp": "image/webp", ".jpg": "image/jpeg", ".json": "application/json",
  ".flac": "audio/flac", ".webm": "audio/webm", ".m4a": "audio/mp4",
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
};

class TooLarge extends Error {}

function digest(s: string): Buffer {
  return createHash("sha256").update(s).digest();
}

export function tokenMatches(header: string | undefined, token: string): boolean {
  const m = /^Bearer\s+(\S+)$/i.exec(header ?? "");
  return !!m && timingSafeEqual(digest(m[1]!), digest(token));
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const json = JSON.stringify(typeof body === "string" ? { error: body } : body);
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers });
  res.end(json);
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const declared = Number(req.headers["content-length"] ?? 0);
  if (declared > limit) throw new TooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new TooLarge();
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

function statusFor(e: unknown): [number, string] {
  if (e instanceof z.ZodError) return [400, e.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")];
  if (e instanceof UserError) return [400, e.message];
  if (e instanceof NotFound) return [404, e.message];
  if (e instanceof NameTaken || e instanceof ReferenceConflict) return [409, e.message];
  if (e instanceof BadImage) return [415, e.message];
  if (e instanceof TooLarge) return [413, "The file is larger than 20 MB."];
  if (e instanceof ComfyUnavailable) return [503, e.message];
  if (e instanceof ComfyJobError) return [502, e.message];
  return [500, "Internal error. See the service log."];
}

/** Which addresses may reach a path: MCP receivers everything, web receivers all but /mcp. */
/** A number from a query string, kept within limits; the fallback when missing or not a number. */
function clampNumber(raw: string | null, min: number, max: number, fallback: number): number {
  const n = raw === null || raw === "" ? NaN : Number(raw);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

export function accessCheck(config: Pick<Config, "host" | "receivers" | "webReceivers">): (ip: string, pathname: string) => boolean {
  // This computer reaches its own LAN address from that same address.
  const mcpIps = new Set(["127.0.0.1", "::1", config.host, ...config.receivers]);
  const webIps = new Set([...mcpIps, ...config.webReceivers]);
  return (ip, pathname) => (pathname === "/mcp" || pathname.startsWith("/mcp/") ? mcpIps : webIps).has(ip);
}

export function createHttpServer(config: Config, forge: Forge, uiDir: string): Server {
  const allowed = accessCheck(config);
  const hostnames = [config.host, "localhost", "127.0.0.1"];
  const validHost = hostHeaderValidation(hostnames);
  const validOrigin = originValidation(hostnames);
  const mcp = toNodeHandler(createMcpHandler(() => createMcpServer(forge)));

  const handle = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> => {
    const p = url.pathname;
    const parts = p.split("/").filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { return "\0"; } });

    // The page shell holds no data, so it loads before sign-in; everything else needs the token.
    if (req.method === "GET" && (p === "/" || p === "/ui" || p.startsWith("/ui/"))) {
      if (p === "/" || p === "/ui") { res.writeHead(302, { Location: "/ui/" }); res.end(); return; }
      const file = parts.slice(1).join("/") || "index.html";
      if (!/^[a-z0-9-]+\.(html|js|css)$/.test(file)) return send(res, 404, "Not found.");
      const data = await fs.readFile(path.join(uiDir, file)).catch(() => undefined);
      if (!data) return send(res, 404, "Not found.");
      res.writeHead(200, { "Content-Type": MIME[path.extname(file)]!, "Cache-Control": "no-cache",
        "Content-Security-Policy": "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
        "X-Content-Type-Options": "nosniff" });
      res.end(data);
      return;
    }

    if (!tokenMatches(req.headers.authorization, config.token)) {
      return send(res, 401, "Missing or wrong token. Send Authorization: Bearer <token>.", { "WWW-Authenticate": 'Bearer realm="forge-assets"' });
    }

    if (p === "/mcp") return mcp(req, res);

    if (parts[0] === "files" && req.method === "GET") {
      const [, name, version, file] = parts;
      if (parts.length !== 4 || !NAME_RE.test(name!) || !VERSION_RE.test(version!) || !FILE_RE.test(file!)) {
        return send(res, 400, "Bad file address. Use /files/{name}/{version}/{file}.");
      }
      const type = await forge.library.typeOf(name!);
      if (!type) return send(res, 404, `No asset named "${name}".`);
      const full = safeJoin(forge.library.root, TYPE_DIRS[type], name!, version!, file!);
      const st = await fs.stat(full).catch(() => undefined);
      if (!st?.isFile()) return send(res, 404, "No such file.");
      res.writeHead(200, {
        "Content-Type": MIME[path.extname(file!)] ?? "application/octet-stream",
        "Content-Length": String(st.size), "Cache-Control": "private, max-age=3600",
        "Content-Disposition": `inline; filename="${name}-${version}-${file}"`, "X-Content-Type-Options": "nosniff",
      });
      createReadStream(full).pipe(res);
      return;
    }

    if (parts[0] === "references" && req.method === "PUT") {
      const name = parts[1];
      if (parts.length !== 2 || !NAME_RE.test(name!) || name!.length > 64) {
        return send(res, 400, "Bad reference name. Use lower-case letters, digits and dashes, like teo-sketch.");
      }
      const body = await readBody(req, MAX_REFERENCE_BYTES);
      const meta = await forge.refs.save(name!, body);
      return send(res, 201, meta);
    }

    if (parts[0] === "api") return api(req, res, parts.slice(1), url);
    return send(res, 404, "Not found.");
  };

  const api = async (req: IncomingMessage, res: ServerResponse, parts: string[], url: URL): Promise<void> => {
    const json = async () => JSON.parse((await readBody(req, 1 << 20)).toString("utf8") || "{}");
    const [a, b, c, d] = parts;
    if (req.method === "GET" && a === "status") return send(res, 200, await forge.status());
    if (a === "jobs" && !b && req.method === "GET") {
      const state = url.searchParams.get("state") ?? undefined;
      return send(res, 200, forge.listJobs(state as never, Number(url.searchParams.get("limit") ?? 50)));
    }
    if (a === "timeline" && !b && req.method === "GET") {
      return send(res, 200, forge.timeline(clampNumber(url.searchParams.get("hours"), 0.25, 24 * 7, 1)));
    }
    if (a === "usage" && !b && req.method === "GET") {
      return send(res, 200, await forge.usage(clampNumber(url.searchParams.get("days"), 0, 3650, 7), clampNumber(url.searchParams.get("tz"), -840, 840, 0)));
    }
    if (a === "jobs" && b === "image" && req.method === "POST") {
      const job = await forge.submitImage(ImageRequest.parse(await json()));
      return send(res, 202, forge.jobView(job));
    }
    if (a === "jobs" && b === "map" && req.method === "POST") {
      return send(res, 202, forge.jobView(await forge.submitMap(MapRequest.parse(await json()))));
    }
    if (a === "jobs" && b === "sound" && req.method === "POST") {
      return send(res, 202, forge.jobView(await forge.submitSound(SoundRequest.parse(await json()))));
    }
    if (a === "jobs" && b === "music" && req.method === "POST") {
      return send(res, 202, forge.jobView(await forge.submitMusic(MusicRequest.parse(await json()))));
    }
    if (a === "jobs" && b && !c && req.method === "GET") return send(res, 200, forge.getJob(b));
    if (a === "jobs" && b && c === "cancel" && req.method === "POST") return send(res, 200, await forge.cancelJob(b));
    if (a === "assets" && !b && req.method === "GET") {
      const q = Object.fromEntries(url.searchParams);
      return send(res, 200, await forge.listAssets(q as never));
    }
    if (a === "assets" && b && c && NAME_RE.test(b) && VERSION_RE.test(c)) {
      if (!d && req.method === "GET") {
        const { record, links } = await forge.getAsset(b, c);
        return send(res, 200, { record, links });
      }
      if (d === "preview" && req.method === "GET") {
        const { preview } = await forge.getAsset(b, c);
        if (!preview) return send(res, 404, "No preview for this asset.");
        res.writeHead(200, { "Content-Type": "image/webp", "Cache-Control": "private, max-age=3600" });
        res.end(preview);
        return;
      }
      if (d === "review" && req.method === "POST") {
        const body = z.object({ status: z.enum(["approved", "rejected"]), note: z.string().max(1000).optional() }).parse(await json());
        return send(res, 200, await forge.review(b, c, body.status, body.note));
      }
      if (d === "mirror" && req.method === "POST") return send(res, 200, await forge.mirror(b, c));
    }
    return send(res, 404, "Not found.");
  };

  return createServer(async (req, res) => {
    const started = Date.now();
    const ip = (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
    const url = new URL(req.url ?? "/", "http://forge.invalid");
    res.on("finish", () => log("http", { ip, method: req.method, path: url.pathname, status: res.statusCode, ms: Date.now() - started }));
    if (!allowed(ip, url.pathname)) { res.writeHead(403).end(); return; }
    if (!validHost(req, res) || !validOrigin(req, res)) return;
    try {
      await requestClient.run(ip, () => handle(req, res, url));
    } catch (e) {
      const [status, message] = statusFor(e);
      if (status === 500) log("http.error", { path: url.pathname, error: e instanceof Error ? e.stack : String(e) });
      if (!res.headersSent) send(res, status, message);
      else res.end();
    }
  });
}
