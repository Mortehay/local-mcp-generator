import { timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import path from "node:path";
import { hostHeaderValidation, originValidation, toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { z } from "zod";
import { ComfyJobError, ComfyUnavailable } from "./comfy.js";
import { DEFAULT_RULES, RulesInput } from "./check-rules.js";
import { type Firewall, FirewallRequest } from "./firewall.js";
import { type Access, LISTS, type ListName, parseEntry } from "./access.js";
import type { Config } from "./config.js";
import { currentClient, requestClient, requestSource, requestUser, type Source } from "./client.js";
import { ConceptInput, ConceptRefused } from "./concepts.js";
import { type Forge, type Page, UserError } from "./forge.js";
import { MusicRequest, SoundRequest } from "./audio-jobs.js";
import { ImageRequest } from "./image.js";
import { ConceptRequest, ExpandRequest, LoreRequest } from "./imagine.js";
import { LlmUnavailable } from "./llm.js";
import { GiverId, GiverInput, GiverNotFound } from "./givers.js";
import { RefReused } from "./jobs.js";
import { LoreEntryInput, LoreNotFound } from "./lore.js";
import { DIRECTIONS, SPRITE_ACTIONS } from "./sprite-actions.js";
import { SpriteAnimate, SpriteCreate, SpriteNotFound, SpriteRefused, SpriteReframe, SpriteReview, SpriteViews } from "./sprites.js";
import { LeaseRequest } from "./lease.js";
import { MixRequest } from "./mix.js";
import { ShowRequest } from "./show.js";
import { SpeechRequest } from "./speech.js";
import { MapRequest } from "./map.js";
import { ModelRequest } from "./model.js";
import { PrintHeight } from "./print.js";
import { sha256 } from "./hashes.js";
import { NameTaken, NotFound } from "./library.js";
import { log } from "./log.js";
import { ASSET_TYPES, FILE_RE, NAME_RE, TYPE_DIRS, VERSION_RE, safeJoin } from "./names.js";
import { BadImage, MAX_REFERENCE_BYTES, ReferenceConflict } from "./references.js";
import { digest, type Issued, TOKEN_ACCESS, type Tokens } from "./tokens.js";
import { createMcpServer } from "./tools.js";

const MIME: Record<string, string> = {
  ".png": "image/png", ".webp": "image/webp", ".jpg": "image/jpeg", ".json": "application/json",
  ".flac": "audio/flac", ".webm": "audio/webm", ".m4a": "audio/mp4", ".wav": "audio/wav", ".mp4": "video/mp4", ".vtt": "text/vtt; charset=utf-8", ".glb": "model/gltf-binary",
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
};

class TooLarge extends Error {}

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
  if (e instanceof UserError || e instanceof ConceptRefused) return [400, e.message];
  if (e instanceof AdminRefused) return [e.status, e.message];
  if (e instanceof NotFound || e instanceof LoreNotFound) return [404, e.message];
  if (e instanceof SpriteNotFound || e instanceof GiverNotFound) return [404, e.message];
  if (e instanceof SpriteRefused || e instanceof RefReused) return [409, e.message];
  if (e instanceof LlmUnavailable) return [503, e.message];
  if (e instanceof NameTaken || e instanceof ReferenceConflict) return [409, e.message];
  if (e instanceof BadImage) return [415, e.message];
  if (e instanceof TooLarge) return [413, "The file is larger than 20 MB."];
  if (e instanceof ComfyUnavailable) return [503, e.message];
  if (e instanceof ComfyJobError) return [502, e.message];
  return [500, "Internal error. See the service log."];
}

/** A number from a query string, kept within limits; the fallback when missing or not a number. */
function clampNumber(raw: string | null, min: number, max: number, fallback: number): number {
  const n = raw === null || raw === "" ? NaN : Number(raw);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

/** The part of a long list a request asks for: 30 rows from the start unless it says otherwise. */
function pageOf(url: URL): Page {
  const q = url.searchParams;
  return {
    search: (q.get("search") ?? "").slice(0, 200).trim(),
    limit: Math.floor(clampNumber(q.get("limit"), 1, 200, 30)),
    offset: Math.floor(clampNumber(q.get("offset"), 0, Number.MAX_SAFE_INTEGER, 0)),
  };
}

class AdminRefused extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const AccessChange = z.object({ list: z.enum(LISTS), value: z.string().min(1).max(253), note: z.string().max(200).default("") });
const NewToken = z.object({
  name: z.string().trim().min(1, "say whose token it is").max(60).regex(/^[^\p{C}]+$/u, "use letters, digits, spaces and signs only"),
  access: z.enum(TOKEN_ACCESS),
  /** Also lets this computer in, so one form is enough for a new person. */
  address: z.string().max(253).default(""),
});

/** What a computer the service doesn't let in is told: where on the asset computer to fix it. */
export function refusedMessage(ip: string): string {
  return `This computer (${ip}) is not allowed to use Forge Assets. On the asset computer, open the web page's Admin tab: ` +
    "add this computer under \"Let in a computer\", and if a firewall is on, open the port to it in the Firewall section.";
}

export function createHttpServer(config: Config, forge: Forge, uiDir: string, access: Access, tokens: Tokens, firewall?: Firewall): Server {
  // The page carries this, and compares it with the status to notice that it is older than the service.
  let uiVersion: Promise<string> | undefined;
  const pageVersion = () => uiVersion ??= fs.readdir(uiDir).then(async (files) =>
    sha256(Buffer.concat(await Promise.all(files.sort().map((f) => fs.readFile(path.join(uiDir, f)))))).slice(0, 12));
  // The Host and Origin checks take a fixed list, so they are rebuilt when the admin panel changes it.
  let validHost = hostHeaderValidation(access.hostnames());
  let validOrigin = originValidation(access.hostnames());
  access.onChange(() => {
    validHost = hostHeaderValidation(access.hostnames());
    validOrigin = originValidation(access.hostnames());
  });

  /** The admin panel: only on this computer, and only with ADMIN_TOKEN on top of the usual token. */
  const requireAdmin = (req: IncomingMessage) => {
    if (!access.isThisComputer(currentClient())) {
      throw new AdminRefused(403, `The admin panel works only on the asset computer itself. Open ${config.publicUrl}/ui/ there.`);
    }
    if (!config.adminToken) throw new AdminRefused(503, "The admin panel is off: there is no ADMIN_TOKEN in .env. Run make token, then make forge-restart.");
    const given = req.headers["x-forge-admin"];
    if (typeof given !== "string" || !timingSafeEqual(digest(given), digest(config.adminToken))) {
      // Not 401: the page reads 401 as a wrong FORGE_TOKEN and signs out entirely.
      throw new AdminRefused(403, "Wrong admin password. It is ADMIN_TOKEN in .env on the asset computer.");
    }
  };
  const accessView = () => ({ port: config.port, url: config.publicUrl, lists: access.view(), tokens: tokens.view() });
  const issuedView = (issued: Issued) => ({ ...accessView(), issued });
  const mcp = toNodeHandler(createMcpHandler(() => createMcpServer(forge)));

  const handle = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> => {
    const p = url.pathname;
    const parts = p.split("/").filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { return "\0"; } });

    // The page shell holds no data, so it loads before sign-in; everything else needs the token.
    if (req.method === "GET" && (p === "/" || p === "/ui" || p.startsWith("/ui/"))) {
      if (p === "/" || p === "/ui") { res.writeHead(302, { Location: "/ui/" }); res.end(); return; }
      const file = parts.slice(1).join("/") || "index.html";
      if (!/^[a-z0-9-]+\.(html|js|css|png|webp)$/.test(file)) return send(res, 404, "Not found.");
      const data = await fs.readFile(path.join(uiDir, file)).catch(() => undefined);
      if (!data) return send(res, 404, "Not found.");
      res.writeHead(200, { "Content-Type": MIME[path.extname(file)]!, "Cache-Control": "no-cache",
        "Content-Security-Policy": "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self'; script-src 'self'; connect-src 'self' blob:; frame-ancestors 'none'",
        "X-Content-Type-Options": "nosniff" });
      res.end(file === "index.html" ? data.toString().replace("{{version}}", await pageVersion()) : data);
      return;
    }

    const holder = tokens.holder(req.headers.authorization);
    if (!holder) {
      return send(res, 401, "Missing or wrong token. Send Authorization: Bearer <token>.", { "WWW-Authenticate": 'Bearer realm="forge-assets"' });
    }

    if (p === "/mcp" && holder.access !== "mcp") return send(res, 403, "This token is for the web page only, not MCP.");
    return requestUser.run(holder.name, () => serve(req, res, url, parts));
  };

  /** Everything behind the token. */
  const serve = async (req: IncomingMessage, res: ServerResponse, url: URL, parts: string[]): Promise<void> => {
    if (url.pathname === "/mcp") return mcp(req, res);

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

    if (parts[0] === "sprites" && req.method === "GET") return spriteFile(res, parts.slice(1));

    if (parts[0] === "references" && req.method === "PUT") {
      const name = parts[1];
      if (parts.length !== 2 || !NAME_RE.test(name!) || name!.length > 64) {
        return send(res, 400, "Bad reference name. Use lower-case letters, digits and dashes, like teo-sketch.");
      }
      const body = await readBody(req, MAX_REFERENCE_BYTES);
      const meta = await forge.actions.record("upload reference", name!, () => forge.refs.save(name!, body));
      return send(res, 201, meta);
    }

    if (parts[0] === "api") return api(req, res, parts.slice(1), url);
    return send(res, 404, "Not found.");
  };

  const DIRECTION = DIRECTIONS.join("|"), ACTION = `${SPRITE_ACTIONS.join("|")}|do-something\\.[a-z0-9]+(?:-[a-z0-9]+)*`;
  const SPRITE_FILE = new RegExp(`^(views/(${DIRECTION})/v\\d{3}\\.png|cells/(${ACTION})/(${DIRECTION})/v\\d{3}/(preview\\.webp|strip\\.png|clip/\\d{3}\\.png))$`);
  const SHEET = new RegExp(`^sheets/(${ACTION})\\.(png|json)$`);

  /** A set's pictures, and its sheets, which are put together from the approved cells when asked for. */
  const spriteFile = async (res: ServerResponse, [name, ...rest]: string[]): Promise<void> => {
    const file = rest.join("/");
    if (!name || !NAME_RE.test(name)) return send(res, 400, "Bad sprite set name.");
    const sheet = SHEET.exec(file);
    if (sheet) {
      const { png, json } = await forge.spriteSheet(name, sheet[1] as never);
      if (sheet[2] === "json") return send(res, 200, json);
      res.writeHead(200, { "Content-Type": "image/png", "Content-Length": String(png.length), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      res.end(png);
      return;
    }
    if (!SPRITE_FILE.test(file)) return send(res, 400, "Bad sprite file address. Take the links from sprite_get.");
    const data = await fs.readFile(forge.sprites.path(name, file)).catch(() => undefined);
    if (!data) return send(res, 404, "No such file.");
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)]!, "Content-Length": String(data.length), "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" });
    res.end(data);
  };

  const api = async (req: IncomingMessage, res: ServerResponse, parts: string[], url: URL): Promise<void> => {
    const json = async () => JSON.parse((await readBody(req, 1 << 20)).toString("utf8") || "{}");
    const [a, b, c, d] = parts;
    if (req.method === "GET" && a === "status") return send(res, 200, { ...await forge.status(), page: await pageVersion() });
    if (a === "admin" && !b && req.method === "GET") {
      return send(res, 200, { thisComputer: access.isThisComputer(currentClient()), configured: !!config.adminToken, url: `${config.publicUrl}/ui/` });
    }
    if (a === "admin" && b === "access" && !c && req.method === "GET") {
      requireAdmin(req);
      return send(res, 200, accessView());
    }
    if (a === "admin" && b === "access" && req.method === "POST" && (!c || c === "remove")) {
      requireAdmin(req);
      const body = AccessChange.parse(await json());
      await forge.actions.record(c === "remove" ? "remove access" : "allow access", body.value, async () => {
        if (c === "remove") await access.remove(body.list as ListName, body.value);
        else await access.add(body.list as ListName, body.value, body.note);
      }, body.list);
      return send(res, 200, accessView());
    }
    if (a === "jobs" && !b && req.method === "GET") {
      const state = url.searchParams.get("state") ?? undefined;
      return send(res, 200, forge.listJobs(state as never, Number(url.searchParams.get("limit") ?? 50)));
    }
    if (a === "admin" && b === "tokens" && req.method === "POST") {
      requireAdmin(req);
      if (!c) {
        const body = NewToken.parse(await json());
        const address = body.address.trim() ? parseEntry(body.address).value : undefined;
        return send(res, 200, issuedView(await forge.actions.record("create token", body.name, async () => {
          const issued = await tokens.create(body.name, body.access);
          const lists = access.view(), listed = body.access === "mcp" ? lists.mcp : [...lists.mcp, ...lists.web];
          if (address && !listed.some((r) => r.value === address)) await access.add(body.access, address, body.name);
          return issued;
        }, [body.access === "web" ? "web page only" : "MCP and web page", address].filter(Boolean).join(", "))));
      }
      if (d === "regenerate") return send(res, 200, issuedView(await forge.actions.record("regenerate token", tokens.nameOf(c), () => tokens.regenerate(c))));
      if (d === "revoke") {
        await forge.actions.record("revoke token", tokens.nameOf(c), () => tokens.revoke(c));
        return send(res, 200, accessView());
      }
    }
    if (a === "admin" && b === "firewall" && !c && firewall) {
      requireAdmin(req);
      if (req.method === "POST") {
        const body = FirewallRequest.parse(await json());
        await forge.actions.record("change firewall", body.enabled ? "on" : "off", () => firewall.set(body),
          Object.entries(body.modes).map(([k, v]) => `${k}: ${v}`).join(", "));
      } else if (req.method !== "GET") return send(res, 404, "Not found.");
      return send(res, 200, await firewall.view());
    }
    if (a === "concepts" && !d) {
      const { concepts } = forge.engine;
      const view = (selected?: string) => send(res, 200, { ...forge.conceptsView(), selected });
      if (!b && req.method === "GET") return view();
      if (!b && req.method === "POST") {
        const input = ConceptInput.parse(await json());
        return view((await forge.actions.record("create concept", input.title, () => concepts.create(input))).id);
      }
      if (b === "draft" && !c && req.method === "POST") return send(res, 200, await forge.draftConcept(ConceptRequest.parse(await json())));
      if (b && c === "preview" && req.method === "POST") return send(res, 202, forge.jobView(await forge.submitConceptPreview(b)));
      if (b && c === "preview" && req.method === "GET") {
        const picture = concepts.preview(b);
        if (!picture) return send(res, 404, "This concept has no preview yet.");
        res.writeHead(200, { "Content-Type": "image/webp", "Content-Length": String(picture.length), "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" });
        res.end(picture);
        return;
      }
      if (b && c === "use" && req.method === "POST") {
        await forge.actions.record("use concept", b, () => concepts.use(b));
        return view(b);
      }
      if (b && !c && req.method === "PUT") {
        const input = ConceptInput.parse(await json());
        await forge.actions.record("change concept", b, () => concepts.save(b, input));
        return view(b);
      }
      if (b && !c && req.method === "DELETE") {
        await forge.actions.record("remove own concept", b, () => concepts.remove(b));
        return view(b);
      }
      return send(res, 404, "Not found.");
    }
    if (a === "admin" && b === "check-rules" && !c) {
      requireAdmin(req);
      const { rules } = forge.checker;
      if (req.method === "PUT") {
        const next = RulesInput.parse(await json());
        await forge.actions.record("change check rules", undefined, () => rules.save(next));
      } else if (req.method === "DELETE") await forge.actions.record("reset check rules", undefined, () => rules.reset());
      else if (req.method !== "GET") return send(res, 404, "Not found.");
      return send(res, 200, { rules: rules.current, defaults: DEFAULT_RULES, own: rules.own, error: rules.error, totals: forge.checker.totals() });
    }
    if (a === "history" && !b && req.method === "GET") {
      const state = z.enum(["queued", "running", "processing", "done", "failed", "cancelled"]).optional().parse(url.searchParams.get("state") || undefined);
      return send(res, 200, forge.jobHistory({ ...pageOf(url), state }));
    }
    if (a === "library" && !b && req.method === "GET") {
      const type = z.enum(ASSET_TYPES).optional().parse(url.searchParams.get("type") || undefined);
      const status = z.enum(["new", "approved", "rejected"]).optional().parse(url.searchParams.get("status") || undefined);
      const check = z.enum(["ok", "warn", "bad"]).optional().parse(url.searchParams.get("check") || undefined);
      return send(res, 200, await forge.libraryPage({ ...pageOf(url), type, status, check }));
    }
    if (a === "timeline" && !b && req.method === "GET") {
      return send(res, 200, await forge.timeline(clampNumber(url.searchParams.get("hours"), 0.25, 24 * 7, 1)));
    }
    if (a === "actions" && !b && req.method === "GET") {
      const source = z.enum(["mcp", "web", "script", "direct", "unknown"]).optional().parse(url.searchParams.get("source") || undefined);
      return send(res, 200, await forge.listActions(clampNumber(url.searchParams.get("hours"), 0.25, 24 * 3650, 24), source, pageOf(url)));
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
    if (a === "jobs" && b === "model" && req.method === "POST") {
      return send(res, 202, forge.jobView(await forge.submitModel(ModelRequest.parse(await json()))));
    }
    if (a === "jobs" && b === "sound" && req.method === "POST") {
      return send(res, 202, forge.jobView(await forge.submitSound(SoundRequest.parse(await json()))));
    }
    if (a === "jobs" && b === "music" && req.method === "POST") {
      return send(res, 202, forge.jobView(await forge.submitMusic(MusicRequest.parse(await json()))));
    }
    if (a === "jobs" && b === "speech" && req.method === "POST") {
      return send(res, 202, forge.jobView(await forge.submitSpeech(SpeechRequest.parse(await json()))));
    }
    if (a === "jobs" && b === "show" && req.method === "POST") {
      return send(res, 202, forge.jobView(await forge.submitShow(ShowRequest.parse(await json()))));
    }
    if (a === "mix" && !b && req.method === "POST") return send(res, 200, await forge.mix(MixRequest.parse(await json())));
    if (a === "jobs" && b === "lore" && req.method === "POST") {
      return send(res, 202, forge.jobView(await forge.submitLore(LoreRequest.parse(await json()))));
    }
    if (a === "givers" && !b && req.method === "GET") return send(res, 200, forge.listGivers());
    if (a === "givers" && b) {
      if (!c && req.method === "PUT") return send(res, 200, await forge.setGiver(GiverInput.parse({ ...(await json() as object), giver: b })));
      const { giver } = GiverId.parse({ giver: b });
      if (!c && req.method === "DELETE") return send(res, 200, await forge.removeGiver(giver));
      if ((c === "pause" || c === "resume") && req.method === "POST") return send(res, 200, await forge.pauseGiver(giver, c === "pause"));
    }
    if (a === "leases" && !b && req.method === "POST") return send(res, 202, forge.jobView(await forge.submitLease(LeaseRequest.parse(await json()))));
    if (a === "leases" && b && (c === "beat" || c === "release") && req.method === "POST") {
      const job = forge.getJob(b);
      if (job.type !== "vision") return send(res, 404, "Not a card lease.");
      if (["queued", "running"].includes(job.state)) forge.leases[c](b);
      return send(res, 200, job);
    }
    if (a === "expand" && !b && req.method === "POST") return send(res, 200, await forge.expand(ExpandRequest.parse(await json())));
    if (a === "sprites" && !b && req.method === "GET") return send(res, 200, await forge.listSprites());
    if (a === "sprites" && !b && req.method === "POST") return send(res, 201, await forge.createSprite(SpriteCreate.parse(await json())));
    if (a === "sprites" && b && NAME_RE.test(b)) {
      const body = async () => ({ ...(await json()), name: b });
      if (!c && req.method === "GET") return send(res, 200, await forge.getSprite(b));
      if (c === "views" && req.method === "POST") return send(res, 202, forge.jobView(await forge.submitSpriteViews(SpriteViews.parse(await body()))));
      if (c === "animate" && req.method === "POST") return send(res, 202, forge.jobView(await forge.submitSpriteAnimate(SpriteAnimate.parse(await body()))));
      if (c === "review" && req.method === "POST") return send(res, 200, await forge.reviewSprite(SpriteReview.parse(await body())));
      if (c === "reframe" && req.method === "POST") return send(res, 200, await forge.reframeSprite(SpriteReframe.parse(await body())));
    }
    if (a === "lore" && !b && req.method === "GET") return send(res, 200, await forge.listLore());
    if (a === "lore" && b && !c && NAME_RE.test(b)) {
      if (req.method === "GET") return send(res, 200, await forge.getLore(b));
      if (req.method === "PUT") return send(res, 200, await forge.writeLore(LoreEntryInput.parse({ ...(await json()), name: b })));
      if (req.method === "DELETE") { await forge.removeLore(b); return send(res, 200, { removed: b }); }
    }
    if (a === "jobs" && b && !c && req.method === "GET") return send(res, 200, forge.getJob(b));
    if (a === "jobs" && b && c === "cancel" && req.method === "POST") return send(res, 200, await forge.cancelJob(b));
    if (a === "assets" && !b && req.method === "GET") {
      const { type, kind, status, search } = Object.fromEntries(url.searchParams);
      return send(res, 200, await forge.listAssets({ type, kind, status, search } as never));
    }
    if (a === "assets" && b && c && NAME_RE.test(b) && VERSION_RE.test(c)) {
      if (!d && req.method === "GET") {
        const { record, check, links } = await forge.getAsset(b, c);
        return send(res, 200, { record, check, links });
      }
      if (d === "check" && req.method === "GET") return send(res, 200, await forge.checkAsset(b, c));
      if (d === "preview" && req.method === "GET") {
        const { preview } = await forge.getAsset(b, c, true);
        if (!preview) return send(res, 404, "No preview for this asset.");
        res.writeHead(200, { "Content-Type": "image/webp", "Cache-Control": "private, max-age=3600" });
        res.end(preview);
        return;
      }
      if (d === "print" && req.method === "GET") {
        const { info, warnings } = await forge.modelPrint(b, c, PrintHeight.parse(url.searchParams.get("height")));
        return send(res, 200, { info, warnings });
      }
      if (d === "print.stl" && req.method === "GET") {
        const { stl } = await forge.modelPrint(b, c, PrintHeight.parse(url.searchParams.get("height")));
        res.writeHead(200, { "Content-Type": "model/stl", "Content-Disposition": `attachment; filename="${b}-${c}.stl"` });
        res.end(stl);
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
    if (!access.allowed(ip, url.pathname)) return send(res, 403, refusedMessage(ip));
    if (!validHost(req, res) || !validOrigin(req, res)) return;
    try {
      const source: Source = url.pathname === "/mcp" ? "mcp" : req.headers["x-forge-page"] ? "web" : "script";
      await requestClient.run(ip, () => requestSource.run(source, () => handle(req, res, url)));
    } catch (e) {
      const [status, message] = statusFor(e);
      if (status === 500) log("http.error", { path: url.pathname, error: e instanceof Error ? e.stack : String(e) });
      if (!res.headersSent) send(res, status, message);
      else res.end();
    }
  });
}
