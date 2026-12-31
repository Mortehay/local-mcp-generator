import { printFile } from "../print.js";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { requestClient } from "../client.js";
import { estimate } from "../estimate.js";
import { Access } from "../access.js";
import { refusedMessage } from "../http.js";
import { ImageRequest } from "../image.js";
import type { Job } from "../jobs.js";
import { startService } from "../main.js";
import { FakeComfy, glbFile } from "./fake-comfy.js";
import { FakeLlm } from "./fake-llm.js";
import { FakeTts } from "./fake-tts.js";
import { filled, speaking } from "../mix.js";
import { captions } from "../show.js";
import { pieces } from "../speech.js";
import { ffmpeg } from "../audio.js";

const REPO = path.resolve(import.meta.dirname, "../../..");
const TOKEN = "t".repeat(20) + "0123456789abcdefghijklmnopqrstuvwxyz";
const MODELS = Object.keys(JSON.parse(readFileSync(path.join(REPO, "config/models.json"), "utf8")));

let comfy: FakeComfy;
let llm: FakeLlm;
let tts: FakeTts;
let tmp: string;
let database: string;
let svc: Awaited<ReturnType<typeof startService>> | undefined;

function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    FORGE_TOKEN: TOKEN, FORGE_HOST: "127.0.0.1", FORGE_PORT: "0", COMFY_URL: comfy.url, LLM_URL: llm.url, TTS_URL: tts.url,
    FORGE_DATA: path.join(tmp, "data"), FORGE_WORKFLOWS: path.join(REPO, "workflows"),
    FORGE_CONFIG: path.join(REPO, "config"), COMFY_MODELS: path.join(tmp, "models"),
    COMFY_OUTPUT: path.join(tmp, "comfy-output"), FORGE_UI: path.join(REPO, "service/ui"),
    FORGE_DATABASE_URL: database, FORGE_QUEUE_POLL_MS: "50",
    ...extra,
  };
}

const base = () => `http://127.0.0.1:${svc!.port}`;
const auth = { Authorization: `Bearer ${TOKEN}` };

async function connect(modern = false, token = TOKEN): Promise<Client> {
  const client = new Client({ name: "test", version: "1" }, modern ? { versionNegotiation: { mode: "auto" } } : {});
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base()}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const r: any = await client.callTool({ name, arguments: args });
  const t = r.content.find((c: any) => c.type === "text")?.text ?? "";
  let data: any;
  try { data = JSON.parse(t); } catch { data = t; }
  return { isError: !!r.isError, data, content: r.content as any[] };
}

async function waitJob(client: Client, jobId: string, timeoutMs = 15000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const { data } = await call(client, "job_get", { jobId });
    if (["done", "failed", "cancelled"].includes(data.state)) return data;
    if (Date.now() > end) throw new Error(`job ${jobId} stuck in ${data.state}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const image = (name: string, extra: Record<string, unknown> = {}) => ({ name, kind: "creature", prompt: "a brass beetle", width: 512, height: 512, ...extra });

beforeAll(async () => {
  comfy = new FakeComfy();
  await comfy.start();
  llm = new FakeLlm();
  await llm.start();
  tts = new FakeTts();
  await tts.start();
});
afterAll(async () => { await comfy.stop(); await llm.stop(); await tts.stop(); });

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "forge-test-"));
  // A fresh database per test; DBOS creates it on first use.
  database = `${process.env.FORGE_TEST_DATABASE ?? "postgresql://test:test@127.0.0.1:5432"}/forge_${randomBytes(6).toString("hex")}`;
  for (const m of MODELS) {
    await fs.mkdir(path.dirname(path.join(tmp, "models", m)), { recursive: true });
    await fs.writeFile(path.join(tmp, "models", m), m);
  }
  comfy.delayMs = 150; comfy.oomTimes = 0; comfy.audioSeconds = undefined; comfy.emptyMesh = false; comfy.cutouts = []; comfy.maxActive = 0; comfy.prompts = []; llm.requests = []; llm.loaded = undefined; tts.requests = []; tts.loaded = null; tts.ranOn = 0;
  svc = await startService(env());
});
afterEach(async () => {
  await svc?.close();
  svc = undefined;
  await fs.rm(tmp, { recursive: true, force: true });
});

describe("configuration", () => {
  it("refuses to start without a token, with a short token, or on a public address", async () => {
    await expect(startService(env({ FORGE_TOKEN: "" }))).rejects.toThrow(/FORGE_TOKEN/);
    await expect(startService(env({ FORGE_TOKEN: "short" }))).rejects.toThrow(/32 random bytes/);
    await expect(startService(env({ FORGE_HOST: "8.8.8.8" }))).rejects.toThrow(/home-network/);
    await expect(startService(env({ MCP_RECEIVERS: "192.168.0.5,1.1.1.1" }))).rejects.toThrow(/not a home-network address: 1.1.1.1/);
    await expect(startService(env({ WEB_RECEIVERS: "8.8.4.4" }))).rejects.toThrow(/WEB_RECEIVERS: not a home-network address: 8.8.4.4/);
    await expect(startService(env({ WEB_RECEIVERS: "laptop" }))).rejects.toThrow(/not an IP address: laptop/);
  });

  it("lets web receivers use the page, API and files, but not MCP", async () => {
    const access = new Access({ host: "192.168.0.217", receivers: ["192.168.0.247"], webReceivers: ["192.168.0.30"], dataDir: path.join(tmp, "data") });
    await access.start();
    const allowed = (ip: string, p: string) => access.allowed(ip, p);
    for (const p of ["/ui/", "/api/assets", "/files/teo/v002/transparent.png", "/references/x"]) {
      expect(allowed("192.168.0.30", p), p).toBe(true);
      expect(allowed("192.168.0.247", p), p).toBe(true);
      expect(allowed("192.168.0.99", p), p).toBe(false);
    }
    for (const p of ["/mcp", "/mcp/"]) {
      expect(allowed("192.168.0.30", p), p).toBe(false);
      expect(allowed("192.168.0.247", p), p).toBe(true);
      expect(allowed("127.0.0.1", p), p).toBe(true);
      expect(allowed("192.168.0.217", p), p).toBe(true);
    }
    access.stop();
  });
});

describe("authentication", () => {
  it("refuses requests with no token or a wrong token on every route", async () => {
    for (const headers of [{}, { Authorization: `Bearer ${"x".repeat(60)}` }, { Authorization: TOKEN }]) {
      expect((await fetch(`${base()}/mcp`, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: "{}" })).status).toBe(401);
      expect((await fetch(`${base()}/files/a/v001/original.png`, { headers })).status).toBe(401);
      expect((await fetch(`${base()}/references/a`, { method: "PUT", headers, body: "x" })).status).toBe(401);
      expect((await fetch(`${base()}/api/status`, { headers })).status).toBe(401);
    }
    await expect(connect(false, "y".repeat(50))).rejects.toThrow();
  });

  it("accepts the right token, over both protocol versions", async () => {
    for (const modern of [false, true]) {
      const c = await connect(modern);
      const tools = await c.listTools();
      expect(tools.tools.map((t) => t.name)).toContain("generate_image");
      await c.close();
    }
  });

  it("refuses a foreign Origin", async () => {
    const r = await fetch(`${base()}/api/status`, { headers: { ...auth, Origin: "http://evil.example" } });
    expect(r.status).toBe(403);
  });
});

describe("web page", () => {
  it("serves the page shell without a token, but no data", async () => {
    const page = await fetch(`${base()}/ui/`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain("script-src 'self'");
    const html = await page.text();
    expect(html).toContain("Forge Assets");
    const { page: version }: any = await (await fetch(`${base()}/api/status`, { headers: auth })).json();
    expect(version).toMatch(/^[0-9a-f]{12}$/);
    expect(html).toContain(`data-version="${version}"`);
    expect((await fetch(`${base()}/ui/app.js`)).status).toBe(200);
    const icon = await fetch(`${base()}/ui/favicon-32.png`);
    expect(icon.status).toBe(200);
    expect(icon.headers.get("content-type")).toBe("image/png");
    for (const p of ["/ui/..%2Fsrc%2Fmain.ts", "/ui/x.json", "/ui/sub/app.js"]) expect((await fetch(base() + p)).status, p).toBe(404);
    expect((await fetch(`${base()}/api/jobs`)).status).toBe(401);
  });

  it("submits, lists and reviews through the same actions as MCP", async () => {
    const post = (p: string, body: unknown) => fetch(base() + p, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const bad = await post("/api/jobs/image", image("../x"));
    expect(bad.status).toBe(400);
    const job = await (await post("/api/jobs/image", image("from-web"))).json();
    const c = await connect();
    expect((await waitJob(c, job.id)).state).toBe("done");
    const preview = await fetch(`${base()}/api/assets/from-web/v001/preview`, { headers: auth });
    expect(preview.headers.get("content-type")).toBe("image/webp");
    expect((await post("/api/assets/from-web/v001/review", { status: "rejected", note: "too dark" })).status).toBe(200);
    expect((await call(c, "asset_get", { name: "from-web", version: "v001" })).data.record.note).toBe("too dark");
    await c.close();
  });
});

describe("names", () => {
  const bad = ["../x", "..", "a/b", "A", "x y", "-x", "x-", "x--y", "x_y", "%2e%2e", "a".repeat(65), ""];

  it("are refused by every tool that takes one", async () => {
    const c = await connect();
    for (const name of bad) {
      expect((await call(c, "generate_image", image(name))).isError, name).toBe(true);
      expect((await call(c, "asset_get", { name, version: "v001" })).isError, name).toBe(true);
      expect((await call(c, "asset_review", { name, version: "v001", status: "rejected" })).isError, name).toBe(true);
      expect((await call(c, "generate_image", image("ok", { references: [name] }))).isError, name).toBe(true);
      expect((await call(c, "generate_map", worldMap({ name }))).isError, name).toBe(true);
      expect((await call(c, "generate_sound", { name, prompt: "clang", seconds: 1 })).isError, name).toBe(true);
      expect((await call(c, "generate_music", { name, prompt: "drums", seconds: 30 })).isError, name).toBe(true);
      expect((await call(c, "generate_model", { name, kind: "prop", prompt: "an anvil" })).isError, name).toBe(true);
    }
    expect((await call(c, "asset_get", { name: "ok", version: "../v001" })).isError).toBe(true);
    await c.close();
  });

  it("are refused by file and reference addresses", async () => {
    const paths = ["/files/..%2F..%2Fetc/v001/passwd", "/files/x/v001/..%2Frecord.json", "/files/x/..%2Fv001/a.png",
      "/files/x/v001/.env", "/files/X/v001/a.png", "/files/x/v1/a.png", "/files/x/v001/a/b.png", "/files/%2e%2e/v001/a.png"];
    for (const p of paths) {
      const s = (await fetch(base() + p, { headers: auth })).status;
      expect([400, 404], p).toContain(s);
    }
    for (const p of ["/references/..%2Fx", "/references/A", "/references/a%2Fb", "/references/.."]) {
      expect([400, 404], p).toContain((await fetch(base() + p, { method: "PUT", headers: auth, body: "x" })).status);
    }
  });
});

describe("jobs", () => {
  it("run one at a time, in order, and make files with records", async () => {
    const c = await connect();
    const ids = [];
    for (let i = 0; i < 3; i++) ids.push((await call(c, "generate_image", image(`beetle-${i}`, { count: 2, seed: 100 * i }))).data.jobId);
    const done = [];
    for (const id of ids) done.push(await waitJob(c, id));
    expect(done.map((d) => d.state)).toEqual(["done", "done", "done"]);
    expect(comfy.maxActive).toBe(1);
    expect(done[0].versions).toMatchObject([{ name: "beetle-0", version: "v001" }, { name: "beetle-0", version: "v002" }]);
    const a = await call(c, "asset_get", { name: "beetle-0", version: "v002" });
    expect(a.data.record.seed).toBe(1);
    expect(a.data.record.prompt).toBe("a brass beetle");
    expect(a.data.record.models.map((m: any) => m.licence)).toEqual(["Apache-2.0", "Apache-2.0", "Apache-2.0"]);
    expect(a.content.some((x) => x.type === "image" && x.mimeType === "image/webp")).toBe(true);
    const file = await fetch(a.data.links["original.png"].replace(/:\d+\//, `:${svc!.port}/`), { headers: auth });
    expect(file.status).toBe(200);
    expect((await sharp(Buffer.from(await file.arrayBuffer())).metadata()).format).toBe("png");
    await c.close();
  });

  it("survive a restart: the running job resumes at its unfinished version, and queued jobs follow", async () => {
    comfy.delayMs = 1500;
    let c = await connect();
    const first = (await call(c, "generate_image", image("first", { count: 2 }))).data.jobId;
    const second = (await call(c, "generate_image", image("second"))).data.jobId;
    // Restart once version 2 has reached ComfyUI, so it is cut off mid-generation.
    const sent = (suffix: string) => comfy.prompts.some((p) => JSON.stringify(p).includes(`forge/${first}/${suffix}"`));
    for (let i = 0; i < 400 && !sent("1"); i++) await new Promise((r) => setTimeout(r, 10));
    expect(sent("1")).toBe(true);
    await c.close();
    await svc!.close();
    svc = await startService(env());
    c = await connect();
    const f = await waitJob(c, first);
    expect(f.state).toBe("done");
    expect(f.versions).toMatchObject([{ name: "first", version: "v001" }, { name: "first", version: "v002" }]);
    // Version 1 ran once; version 2 was cut off and ran again; nothing ran a third time.
    expect(comfy.prompts.filter((p) => JSON.stringify(p).includes(`forge/${first}/0`)).length).toBe(1);
    expect(comfy.prompts.filter((p) => JSON.stringify(p).includes(`forge/${first}/1`)).length).toBe(2);
    expect((await waitJob(c, second)).state).toBe("done");
    expect(await fs.readdir(path.join(tmp, "data/library/images/first"))).toEqual(["v001", "v002"]);
    await c.close();
  });

  it("can be cancelled while queued", async () => {
    comfy.delayMs = 400;
    const c = await connect();
    await call(c, "generate_image", image("slow"));
    const queued = (await call(c, "generate_image", image("later"))).data.jobId;
    expect((await call(c, "job_cancel", { jobId: queued })).data.state).toBe("cancelled");
    await c.close();
  });

  it("can be cancelled while running, and the next job starts", async () => {
    comfy.delayMs = 1500;
    const c = await connect();
    const running = (await call(c, "generate_image", image("long"))).data.jobId;
    const next = (await call(c, "generate_image", image("next"))).data.jobId;
    for (let i = 0; i < 200 && (await call(c, "job_get", { jobId: running })).data.state === "queued"; i++) await new Promise((r) => setTimeout(r, 20));
    const cancelled = (await call(c, "job_cancel", { jobId: running })).data;
    expect(cancelled.state, cancelled.error).toBe("cancelled");
    comfy.delayMs = 50;
    expect((await waitJob(c, next)).state).toBe("done");
    await c.close();
  });

  it("stop at the time limit with a plain message", async () => {
    await svc!.close();
    svc = await startService(env({ JOB_TIMEOUT_MINUTES: "0.01" }));
    comfy.delayMs = 3000;
    const c = await connect();
    const id = (await call(c, "generate_image", image("too-slow"))).data.jobId;
    const j = await waitJob(c, id, 10000);
    expect(j.state).toBe("failed");
    expect(j.error).toMatch(/took longer than/);
    await c.close();
  });

  it("are shared fairly between computers and show their place in line", async () => {
    comfy.delayMs = 300;
    const forge = svc!.forge;
    const ask = (client: string, name: string) => requestClient.run(client, () => forge.submitImage(ImageRequest.parse(image(name))));
    const a1 = await ask("192.168.0.10", "a-one");
    const a2 = await ask("192.168.0.10", "a-two");
    const a3 = await ask("192.168.0.10", "a-three");
    const b1 = await ask("192.168.0.20", "b-one");
    const view = forge.getJob(b1.id);
    expect(view.client).toBe("192.168.0.20");
    expect(view.queue).toMatchObject({ jobsAhead: 1 });
    expect((view.queue as { estimatedStartSeconds: number }).estimatedStartSeconds).toBeGreaterThan(0);
    expect(view.checkAgainInSeconds).toBeGreaterThanOrEqual(3);

    const c = await connect();
    for (const j of [a1, a2, a3, b1]) await waitJob(c, j.id);
    const started = [a1, a2, a3, b1].map((j) => ({ name: j.request.name, at: forge.getJob(j.id).startedAt! }));
    expect(started.sort((x, y) => x.at.localeCompare(y.at)).map((x) => x.name)).toEqual(["a-one", "b-one", "a-two", "a-three"]);

    const mine = (await call(c, "generate_image", image("mine"))).data;
    expect(mine.next).toMatch(/every \d+ s/);
    expect((await call(c, "job_get", { jobId: mine.jobId })).data.client).toBe("127.0.0.1");
    await waitJob(c, mine.jobId);
    await c.close();
  });

  it("retry once after running out of memory, freeing models first", async () => {
    comfy.oomTimes = 1;
    const frees = comfy.frees;
    const c = await connect();
    const id = (await call(c, "generate_image", image("oom"))).data.jobId;
    expect((await waitJob(c, id)).state).toBe("done");
    expect(comfy.frees).toBeGreaterThan(frees);
    comfy.oomTimes = 2;
    const id2 = (await call(c, "generate_image", image("oom2"))).data.jobId;
    const j = await waitJob(c, id2);
    expect(j.state).toBe("failed");
    expect(j.error).toMatch(/video memory.*smaller/);
    await c.close();
  });

  it("make a trimmed transparent PNG when asked", async () => {
    const c = await connect();
    const id = (await call(c, "generate_image", image("cutout", { transparent: true }))).data.jobId;
    expect((await waitJob(c, id)).state).toBe("done");
    const a = await call(c, "asset_get", { name: "cutout", version: "v001" });
    const r = await fetch(`${base()}/files/cutout/v001/transparent.png`, { headers: auth });
    const meta = await sharp(Buffer.from(await r.arrayBuffer())).metadata();
    expect([meta.width, meta.height, meta.channels]).toEqual([20 + 32, 30 + 32, 4]);
    expect(a.data.record.models.some((m: any) => m.file.includes("birefnet"))).toBe(true);
    await c.close();
  });

  it("draw a picture and remove its background in one run, so the models stay loaded", async () => {
    const c = await connect();
    const id = (await call(c, "generate_image", image("batch", { transparent: true, count: 3, seed: 7 }))).data.jobId;
    const j = await waitJob(c, id);
    expect(j.state).toBe("done");
    expect(j.versions.map((v: any) => v.version)).toEqual(["v001", "v002", "v003"]);
    expect(comfy.prompts).toHaveLength(3);
    const sent = comfy.prompts[1] as any;
    expect(sent.cut_remove.inputs).toMatchObject({ image: ["decode", 0], bg_removal_model: ["cut_model", 0] });
    expect(sent.cut_save.inputs.images).toEqual(["cut_join", 0]);
    const rec = (await call(c, "asset_get", { name: "batch", version: "v002" })).data.record;
    expect(rec.seed).toBe(8);
    expect(rec.files).toContain("transparent.png");
    await c.close();
  });
});

describe("task givers", () => {
  const giver = async (c: Client, id: string) => (await call(c, "queue_givers")).data.find((g: any) => g.id === id);
  const until = async (ok: () => unknown) => { for (let i = 0; !(await ok()); i++) { if (i > 200) throw new Error("never happened"); await new Promise((r) => setTimeout(r, 50)); } };
  const ask = async (c: Client, name: string) => (await call(c, "generate_image", image(name))).data;

  it("can be paused: waiting and new jobs are held, others run, and resuming keeps the order, over a restart", async () => {
    let c = await connect();
    expect((await call(c, "queue_giver_set", { giver: "space-game", title: "Space Game", names: ["sg-"] })).data).toMatchObject({ id: "space-game", paused: false });
    comfy.delayMs = 500;
    const running = await ask(c, "sg-zero");
    await until(async () => (await call(c, "job_get", { jobId: running.jobId })).data.state !== "queued");
    const held = [await ask(c, "sg-one"), await ask(c, "sg-two")];
    expect((await call(c, "queue_pause", { giver: "space-game" })).data).toMatchObject({ paused: true, running: 1, waiting: 0, onHold: 2 });
    held.push(await ask(c, "sg-three"));
    expect(held[2]).toMatchObject({ state: "queued", paused: { giver: "space-game" }, next: expect.stringMatching(/paused by the owner/) });
    const other = await ask(c, "brass-owl");
    expect(other.queue).toMatchObject({ jobsAhead: 1 });

    expect((await waitJob(c, running.jobId)).state).toBe("done");
    expect((await waitJob(c, other.jobId)).state).toBe("done");
    await until(() => held.every((j) => svc!.forge.queue.get(j.jobId)!.parked));
    expect((await call(c, "job_get", { jobId: held[0].jobId })).data).toMatchObject({ state: "queued", paused: { title: "Space Game" }, progress: { step: "on hold: Space Game is paused" } });
    expect((await call(c, "service_status")).data.queue).toMatchObject({ waiting: 0, onHold: 3, paused: ["Space Game"] });
    await c.close();

    await svc!.close();
    svc = await startService(env());
    c = await connect();
    expect(await giver(c, "space-game")).toMatchObject({ paused: true, onHold: 3 });
    expect((await waitJob(c, (await ask(c, "brass-crow")).jobId)).state).toBe("done");
    expect((await call(c, "job_get", { jobId: held[0].jobId })).data.state).toBe("queued");
    expect((await call(c, "job_cancel", { jobId: held[1].jobId })).data.state).toBe("cancelled");

    comfy.delayMs = 100;
    expect((await call(c, "queue_resume", { giver: "space-game" })).data).toMatchObject({ paused: false, onHold: 0 });
    const [one, three] = [await waitJob(c, held[0].jobId), await waitJob(c, held[2].jobId)];
    expect([one.state, three.state]).toEqual(["done", "done"]);
    expect(one.finishedAt <= three.startedAt).toBe(true);
    expect(one.versions).toHaveLength(1);
    expect((await call(c, "job_get", { jobId: held[1].jobId })).data.state).toBe("cancelled");
    await c.close();
  });

  it("can be paused and resumed in quick turns without losing a job or running it twice", async () => {
    const c = await connect();
    await call(c, "queue_giver_set", { giver: "sg", names: ["sg-"] });
    await call(c, "queue_pause", { giver: "sg" });
    const jobs = [await ask(c, "sg-one"), await ask(c, "sg-two"), await ask(c, "sg-three")];
    await until(() => jobs.every((j) => svc!.forge.queue.get(j.jobId)!.parked));
    for (let i = 0; i < 5; i++) {
      await Promise.all([svc!.forge.pauseGiver("sg", false), svc!.forge.pauseGiver("sg", true)]);
      await new Promise((r) => setTimeout(r, 40));
    }
    expect(svc!.forge.givers.get("sg").pausedAt).toBeTruthy();
    await call(c, "queue_resume", { giver: "sg" });
    for (const j of jobs) expect((await waitJob(c, j.jobId)).versions).toHaveLength(1);
    await c.close();
  });

  it("each get their own share of the queue, even from one computer", async () => {
    const c = await connect();
    await call(c, "queue_giver_set", { giver: "sg", names: ["sg-"] });
    comfy.delayMs = 300;
    const mine = [await ask(c, "sg-one"), await ask(c, "sg-two"), await ask(c, "sg-three")];
    expect((await ask(c, "brass-owl")).queue).toMatchObject({ jobsAhead: 1 });
    for (const j of mine) await waitJob(c, j.jobId);
    await c.close();
  });

  it("are recognised by token first, then by the longest start of a name; leases are never held", async () => {
    const { givers } = svc!.forge;
    await givers.set({ giver: "a", names: ["x-"], people: [] });
    await givers.set({ giver: "b", names: ["x-big-"], people: ["Anna"] });
    const of = (name: string, user?: string) => givers.of({ request: { name }, user }).id;
    expect([of("x-owl"), of("x-big-owl"), of("x-owl", "anna"), of("owl")]).toEqual(["a", "b", "b", "others"]);
    await givers.pause("others", true);
    expect(givers.holding({ type: "image", request: { name: "owl" } })?.id).toBe("others");
    expect(givers.holding({ type: "vision", request: { name: "camera" } })).toBeUndefined();
  });

  it("are managed from the web page too, with plain refusals", async () => {
    const web = async (method: string, p: string, body?: unknown) => {
      const r = await fetch(`${base()}/api/givers${p}`, { method, headers: { ...auth, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, data: await r.json() as any };
    };
    expect((await web("PUT", "/sg", { title: "SG", names: ["sg-"] })).data).toMatchObject({ id: "sg", title: "SG" });
    expect((await web("POST", "/sg/pause")).data.paused).toBe(true);
    expect((await web("PUT", "/sg", { names: ["sg-", "sgx-"] })).data).toMatchObject({ title: "SG", paused: true });
    expect((await web("POST", "/nobody/pause"))).toMatchObject({ status: 404, data: { error: expect.stringMatching(/There are: sg, others/) } });
    expect((await web("PUT", "/sg", { names: [] })).status).toBe(400);
    expect((await web("PUT", "/others", { names: ["x"] })).status).toBe(400);
    expect((await web("DELETE", "/others")).status).toBe(404);
    expect((await web("DELETE", "/sg")).data.map((g: any) => g.id)).toEqual(["others"]);
  });
});

describe("queue estimates", () => {
  const job = (id: string, type: Job["type"], request: Record<string, unknown> = {}): Job =>
    ({ id, type, state: "queued", request, progress: { done: 0, total: 1, step: "" }, versions: [], createdAt: new Date(0).toISOString() });

  it("add a model load whenever the kind of model changes", () => {
    const music = job("m", "music", { seconds: 60 });
    const img = job("i", "image");
    const map = job("p", "map", { places: [{}, {}] });
    const waiting = [music, img, map];
    // Music after images: load 35 + work 8 + 18. Then images again: load 60 + 10. A map uses the image model: no load.
    expect(estimate(music, undefined, waiting, "image")).toMatchObject({ position: 1, jobsAhead: 0, estimatedStartSeconds: 0, estimatedFinishSeconds: 61 });
    expect(estimate(img, undefined, waiting, "image")).toMatchObject({ position: 2, estimatedStartSeconds: 61, estimatedFinishSeconds: 131 });
    expect(estimate(map, undefined, waiting, "image")).toMatchObject({ position: 3, estimatedStartSeconds: 131, estimatedFinishSeconds: 163 });
    expect(estimate(job("x", "sound"), undefined, waiting, "image")).toBeUndefined();
  });

  it("count no model load after a transparent job, which leaves the image model loaded", () => {
    const cutouts = job("c", "image", { count: 4, transparent: true });
    const img = job("i", "image");
    // 4 pictures with their cutouts, 12 each, then 10.
    expect(estimate(cutouts, undefined, [cutouts, img], "image")).toMatchObject({ estimatedFinishSeconds: 48 });
    expect(estimate(img, undefined, [cutouts, img], "image")).toMatchObject({ estimatedStartSeconds: 48, estimatedFinishSeconds: 58 });
  });
});

describe("usage and timeline", () => {
  it("log every model run with its time, loads and output, and summarize per model and computer", async () => {
    const c = await connect();
    await waitJob(c, (await call(c, "generate_image", image("cut", { transparent: true, count: 2 }))).data.jobId);
    const music = (await call(c, "generate_music", { name: "tune", prompt: "drums", seconds: 16, seed: 3 })).data.jobId;
    await waitJob(c, music, 30000);
    const sent = comfy.prompts.at(-1) as any;

    const u = await (await fetch(`${base()}/api/usage?days=0&tz=0`, { headers: auth })).json();
    const by = Object.fromEntries(u.models.map((m: any) => [m.model, m]));
    // Each run draws and cuts out, and counts as one picture.
    expect(by["FLUX.2 klein 4B"]).toMatchObject({ runs: 2, loads: 1, images: 2, failed: 0 });
    expect(by["BiRefNet"]).toBeUndefined();
    expect(by["ACE-Step 1.5"]).toMatchObject({ runs: 1, loads: 1, audioSeconds: sent.latent.inputs.seconds, audioCodes: Math.ceil(sent.prompt.inputs.duration) * 5 });
    expect(by["FLUX.2 klein 4B"].files).toContain("diffusion_models/flux-2-klein-4b-fp8.safetensors");
    expect(u.totals).toMatchObject({ runs: 3, loads: 2, jobs: 2, versions: 3, failedRuns: 0 });
    expect(u.clients).toEqual([expect.objectContaining({ client: "127.0.0.1", jobs: 2, done: 2, versions: 3 })]);
    expect(u.days).toHaveLength(1);
    const cardSeconds = (rows: any[]) => rows.reduce((a, r) => a + Object.values<number>(r.gpuSeconds).reduce((x, y) => x + y, 0), 0);
    expect(u.hours.length).toBeGreaterThanOrEqual(1);
    expect(u.hours[0].hour.slice(0, 10)).toBe(u.days[0].day);
    expect(cardSeconds(u.hours)).toBeCloseTo(cardSeconds(u.days), 0);
    expect(u.firstRunLogged).toBeTruthy();

    const lines = (await fs.readFile(path.join(tmp, "data/usage.jsonl"), "utf8")).trim().split("\n");
    expect(lines).toHaveLength(3);
    await c.close();
  });

  it("count no model load after a service restart while ComfyUI keeps running, but do after ComfyUI restarts", async () => {
    const runOnce = async (name: string) => {
      const c = await connect();
      await waitJob(c, (await call(c, "generate_image", image(name))).data.jobId);
      await c.close();
    };
    const restartService = async () => { await svc!.close(); svc = await startService(env()); };

    await runOnce("first");
    // A text-model run in between doesn't hide the last card run.
    const c = await connect();
    expect((await call(c, "expand_prompt", { type: "image", prompt: "a lamp" })).isError).toBe(false);
    await c.close();
    await restartService();
    await runOnce("second");
    await restartService();
    comfy.restart();
    await runOnce("third");

    const lines = (await fs.readFile(path.join(tmp, "data/usage.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.filter((r) => !r.device).map((r) => r.cold)).toEqual([true, false, true]);
  });

  it("show waiting, running and finished jobs on the timeline", async () => {
    comfy.delayMs = 300;
    const c = await connect();
    const a = (await call(c, "generate_image", image("first"))).data.jobId;
    const b = (await call(c, "generate_image", image("second"))).data.jobId;
    const t = await (await fetch(`${base()}/api/timeline?hours=1`, { headers: auth })).json();
    expect(Date.parse(t.now) - Date.parse(t.from)).toBe(3_600_000);
    const second = t.jobs.find((j: any) => j.id === b);
    expect(second).toMatchObject({ name: "second", type: "image", client: "127.0.0.1", count: 1 });
    expect(second.queue.estimatedFinishSeconds).toBeGreaterThan(0);
    await waitJob(c, a); await waitJob(c, b);
    const done = await (await fetch(`${base()}/api/timeline?hours=abc`, { headers: auth })).json();
    expect(done.jobs.map((j: any) => j.state)).toEqual(["done", "done"]);
    expect(done.jobs.every((j: any) => j.startedAt && j.finishedAt)).toBe(true);
    await c.close();
  });
});

describe("actions", () => {
  const actions = async (query = "") => (await (await fetch(`${base()}/api/actions?hours=1${query}`, { headers: auth })).json()).actions as any[];

  it("mark what came over MCP, from the web page, from a script, and straight to ComfyUI", async () => {
    const c = await connect();
    await waitJob(c, (await call(c, "generate_image", image("by-mcp"))).data.jobId);
    const page = { ...auth, "X-Forge-Page": "1", "Content-Type": "application/json" };
    const job = await (await fetch(`${base()}/api/jobs/image`, { method: "POST", headers: page, body: JSON.stringify(image("by-page")) })).json();
    await waitJob(c, job.id);
    await fetch(`${base()}/api/assets/by-mcp/v001/review`, { method: "POST", headers: page, body: JSON.stringify({ status: "rejected", note: "too dark" }) });
    await fetch(`${base()}/references/not-a-picture`, { method: "PUT", headers: auth, body: "text" });

    const graph = {
      cutout: { class_type: "LoadBackgroundRemovalModel", inputs: { bg_removal_name: "birefnet.safetensors" } },
      load: { class_type: "UNETLoader", inputs: { unet_name: "wan2.2_i2v_high.safetensors" } },
      save: { class_type: "SaveImage", inputs: { filename_prefix: "move/walk" } },
    };
    await fetch(`${comfy.url}/prompt`, { method: "POST", body: JSON.stringify({ prompt: graph, client_id: "by-hand" }) });
    await new Promise((r) => setTimeout(r, 1700));

    const rows = await actions();
    const row = (action: string, target: string) => rows.find((a) => a.action === action && a.target === target);
    expect(row("generate image", "by-mcp")).toMatchObject({ source: "mcp", client: "127.0.0.1", state: "done", versions: [{ name: "by-mcp", version: "v001" }] });
    expect(row("generate image", "by-page")).toMatchObject({ source: "web", state: "done" });
    expect(row("reject", "by-mcp@v001")).toMatchObject({ source: "web", state: "done", detail: "too dark" });
    expect(row("upload reference", "not-a-picture")).toMatchObject({ source: "script", state: "failed", error: expect.stringMatching(/not a PNG/) });
    expect(row("ComfyUI run", "move/walk")).toMatchObject({ source: "direct", state: "done", detail: "Wan 2.2 14B" });
    // The service's own ComfyUI runs are not listed a second time.
    expect(rows.filter((a) => a.target?.startsWith("forge/"))).toEqual([]);
    expect((await actions("&source=mcp")).map((a) => a.target)).toEqual(["by-mcp"]);
    expect((await fetch(`${base()}/api/actions?source=nonsense`, { headers: auth })).status).toBe(400);

    // A direct run stays listed, once, after ComfyUI forgets it and the service restarts.
    comfy.restart();
    await svc!.close(); svc = await startService(env());
    expect((await actions("&source=direct")).map((a) => a.target)).toEqual(["move/walk"]);
    await c.close();
  });

  it("come one page at a time and can be searched, like the job history and the library", async () => {
    const c = await connect();
    for (const name of ["brass-beetle", "iron-gate", "iron-wolf"]) await waitJob(c, (await call(c, "generate_image", image(name))).data.jobId);
    const get = async (p: string) => (await fetch(`${base()}/api/${p}`, { headers: auth })).json() as Promise<any>;
    const names = (rows: any[]) => rows.map((r) => r.request?.name ?? r.target ?? r.name);
    const lists = [["history?", "jobs"], ["actions?hours=1&", "actions"], ["library?", "versions"]] as const;
    for (const [url, key] of lists) {
      const all = await get(url);
      expect(all.total, key).toBe(3);
      const first = await get(`${url}limit=2`), second = await get(`${url}limit=2&offset=2`);
      expect([first.total, first[key].length, second[key].length], key).toEqual([3, 2, 1]);
      expect(names([...first[key], ...second[key]]), key).toEqual(names(all[key]));
      const iron = await get(`${url}search=IRON&limit=1`);
      expect([iron.total, iron[key].length], key).toEqual([2, 1]);
      expect(names((await get(`${url}search=wolf%20iron`))[key]), key).toEqual(["iron-wolf"]);
      expect((await get(`${url}search=dragon`)).total, key).toBe(0);
    }
    expect((await get("history?state=failed")).total).toBe(0);
    for (const bad of ["history?state=x", "library?type=x"]) expect((await fetch(`${base()}/api/${bad}`, { headers: auth })).status, bad).toBe(400);
    await c.close();
  });

  it("show a direct run as busy on the status line and the timeline while it runs", async () => {
    comfy.delayMs = 2500;
    await new Promise((r) => setTimeout(r, 1600));
    const graph = { save: { class_type: "SaveImage", inputs: { filename_prefix: "move/walk" } } };
    await fetch(`${comfy.url}/prompt`, { method: "POST", body: JSON.stringify({ prompt: graph, client_id: "by-hand" }) });
    const get = async (p: string) => (await fetch(`${base()}${p}`, { headers: auth })).json();
    expect((await get("/api/status")).queue).toMatchObject({ running: null, direct: 1 });
    expect((await get("/api/timeline?hours=1")).jobs).toContainEqual(expect.objectContaining({ type: "direct", name: "move/walk", state: "running" }));
    await new Promise((r) => setTimeout(r, 2600));
  });
});

describe("sprites", () => {
  const start = async (c: Client) => {
    await waitJob(c, (await call(c, "generate_image", image("smith"))).data.jobId);
    return call(c, "sprite_create", { name: "smith", source: "smith@v001", description: "a blacksmith holding a hammer", height: 64 });
  };
  const file = (url: string) => fetch(url.replace(/^http:\/\/[^/]+/, base()), { headers: auth });

  it("grow one action and direction at a time, over MCP and the web page, into a sheet", async () => {
    const c = await connect();
    expect((await start(c)).data).toMatchObject({ name: "smith", views: {}, cells: {}, sheets: {} });
    expect((await call(c, "sprite_create", { name: "smith", source: "smith@v001", description: "again" })).isError).toBe(true);

    // An animation starts from an approved view.
    const early = await call(c, "sprite_animate", { name: "smith", action: "move", directions: ["SE"] });
    expect(early).toMatchObject({ isError: true, data: expect.stringMatching(/no approved view for SE/) });
    const views = await waitJob(c, (await call(c, "sprite_views", { name: "smith", directions: ["SE"], count: 2 })).data.jobId);
    expect(views).toMatchObject({ state: "done", result: { sprite: "smith", made: ["view SE v001", "view SE v002"] } });
    // The front is drawn first, and the views are turned from it.
    expect(comfy.prompts.slice(-3).map((p: any) => p.prompt.inputs.prompt)).toEqual([
      expect.stringMatching(/front view eye-level/), expect.stringMatching(/front-left quarter view/), expect.stringMatching(/front-left quarter view/),
    ]);
    await call(c, "sprite_review", { name: "smith", direction: "SE", version: "v002", status: "approved" });

    const made = await waitJob(c, (await call(c, "sprite_animate", { name: "smith", action: "move", directions: ["SE"], frames: 6, seed: 5 })).data.jobId);
    expect(made).toMatchObject({ state: "done", result: { made: ["move SE v001"] } });
    expect((comfy.prompts.at(-1) as any).prompt.inputs.text).toMatch(/a blacksmith holding a hammer walks in place.*lower right.*never rotates/);
    let set = (await call(c, "sprite_get", { name: "smith" })).data;
    const cell = set.cells.move.SE[0];
    expect(cell).toMatchObject({ status: "new", clipFrames: 49, madeFromView: "v002", viewChanged: false });
    expect(cell.frames).toHaveLength(6);
    expect(cell.seam).toBeLessThan(1);
    // Six frames spread over exactly one swing: 20 frames, from 5 to 25.
    expect(cell.frames).toEqual([5, 8, 12, 15, 18, 22]);
    expect(set.sheets).toEqual({});

    // The rest from the web page: approve, take other frames, add a second direction.
    const post = async (what: string, body: unknown) => (await fetch(`${base()}/api/sprites/smith/${what}`, { method: "POST", headers: { ...auth, "X-Forge-Page": "1" }, body: JSON.stringify(body) })).json();
    await post("review", { action: "move", direction: "SE", version: "v001", status: "approved" });
    expect(await post("reframe", { action: "move", direction: "SE", version: "v001", frames: [5, 10, 15, 20] })).toEqual({ version: "v002" });
    expect((await post("reframe", { action: "move", direction: "SE", version: "v001", frames: [5, 10, 15, 60] })).error).toMatch(/frames 0 to 48/);
    await waitJob(c, (await post("views", { directions: ["W"] })).id);
    await post("review", { direction: "W", version: "v001", status: "approved" });
    await waitJob(c, (await post("animate", { action: "move", directions: ["W"], frames: 4 })).id);
    set = await post("review", { action: "move", direction: "W", version: "v001", status: "approved" });

    // The sheet holds the approved versions, one row per direction, and names what is missing.
    const size = set.cell;
    expect(set.sheets.move.directions).toEqual(["SE", "W"]);
    const json = await (await file(set.sheets.move.json)).json();
    expect(json.meta.frameTags).toEqual([{ name: "move-SE", from: 0, to: 5, direction: "forward" }, { name: "move-W", from: 6, to: 9, direction: "forward" }]);
    expect(json.meta.forge).toMatchObject({ versions: { SE: "v001", W: "v001" }, missing: ["N", "NE", "E", "S", "SW", "NW"], loop: true });
    expect(json.frames[6].frame).toEqual({ x: 0, y: size, w: size, h: size });
    const png = await sharp(Buffer.from(await (await file(set.sheets.move.png)).arrayBuffer())).metadata();
    expect(png).toMatchObject({ width: 6 * size, height: 2 * size, hasAlpha: true });

    // Swapping in the re-picked version changes the sheet; the old one can come back.
    set = await post("review", { action: "move", direction: "SE", version: "v002", status: "approved" });
    expect(set.cells.move.SE.map((v: any) => v.status)).toEqual(["new", "approved"]);
    expect((await (await file(set.sheets.move.json)).json()).meta.frameTags[0]).toMatchObject({ from: 0, to: 3 });

    // A new view leaves the finished animation alone, but marks it.
    set = await post("review", { direction: "SE", version: "v001", status: "approved" });
    expect(set.cells.move.SE[0]).toMatchObject({ madeFromView: "v002", viewChanged: true });

    expect((await file(cell.preview)).headers.get("content-type")).toBe("image/webp");
    expect((await fetch(`${base()}/sprites/smith/set.json`, { headers: auth })).status).toBe(400);
    expect((await fetch(cell.preview.replace(/^http:\/\/[^/]+/, base()))).status).toBe(401);
    // Nothing is left loaded after the last sprite.
    expect(comfy.frees).toBeGreaterThan(0);
    await c.close();
  });

  it("turn a vehicle from its own picture, onto one square and scale, and never animate it", async () => {
    const c = await connect();
    await waitJob(c, (await call(c, "generate_image", image("roller"))).data.jobId);
    const create = (more: Record<string, unknown>) => call(c, "sprite_create", { source: "roller@v001", description: "a steam roller", ...more });
    expect((await create({ name: "person", cameraTilt: "elevated" })).isError).toBe(true);
    expect(await create({ name: "roller-set", subject: "vehicle" })).toMatchObject({ isError: true });
    expect((await create({ name: "roller-set", subject: "vehicle", facing: "W", cameraTilt: "elevated" })).data)
      .toMatchObject({ subject: "vehicle", facing: "W", cameraTilt: "elevated", viewSize: 1024, pivot: { x: 512, y: 768 }, actions: {} });
    expect(await call(c, "sprite_views", { name: "roller-set", directions: ["SE"], redoFront: true })).toMatchObject({ isError: true, data: expect.stringMatching(/no front view/) });

    const before = comfy.prompts.length;
    const views = await waitJob(c, (await call(c, "sprite_views", { name: "roller-set", directions: ["SE", "NE"], detail: "the drum lies on its side" })).data.jobId);
    expect(views).toMatchObject({ state: "done", result: { made: ["view SE v001", "view NE v001"] } });
    const prompts = comfy.prompts.slice(before).map((p: any) => p.prompt.inputs.prompt);
    expect(prompts).toEqual([
      expect.stringMatching(/front-left quarter view elevated shot.*lower right corner.*the drum lies on its side$/),
      expect.stringMatching(/back-left quarter view elevated shot.*upper right corner/),
    ]);
    for (const p of prompts) expect(p).not.toMatch(/\b(face|feet|arms|character|stance)\b/);

    const set = (await call(c, "sprite_get", { name: "roller-set" })).data;
    expect(set.views.SE[0].status).toBe("new");
    expect(await sharp(Buffer.from(await (await file(set.views.SE[0].image)).arrayBuffer())).metadata()).toMatchObject({ width: 1024, height: 1024, hasAlpha: true });

    await call(c, "sprite_review", { name: "roller-set", direction: "SE", version: "v001", status: "approved" });
    expect(await call(c, "sprite_animate", { name: "roller-set", action: "move", directions: ["SE"] })).toMatchObject({ isError: true, data: expect.stringMatching(/is a vehicle/) });
    await c.close();
  });

  it("draw a vehicle again when it comes out pointing the way its picture does", async () => {
    const c = await connect();
    const left = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><rect x="20" y="90" width="260" height="60"/><rect x="200" y="20" width="60" height="70"/><circle cx="60" cy="150" r="30"/></svg>')).png().toBuffer();
    const right = await sharp(left).flop().png().toBuffer(), source = await sharp(left).flatten({ background: "#c3c3c6" }).png().toBuffer();
    expect((await fetch(`${base()}/references/cart-picture`, { method: "PUT", headers: auth, body: new Uint8Array(source) })).ok).toBe(true);
    await call(c, "sprite_create", { name: "cart", source: "cart-picture", description: "a cart", subject: "vehicle", facing: "SW" });
    const draw = async (directions: string[]) => {
      const before = comfy.prompts.length;
      await waitJob(c, (await call(c, "sprite_views", { name: "cart", directions, seed: 5 })).data.jobId);
      return comfy.prompts.length - before;
    };
    const latest = async (d: string) => (await call(c, "sprite_get", { name: "cart" })).data.views[d].at(-1);

    comfy.cutouts = [left, right];
    expect(await draw(["SE"])).toBe(2);
    expect((await latest("SE")).notTurned).toBeUndefined();
    expect((await latest("SE")).seed).not.toBe(5);

    comfy.cutouts = [left, left, left];
    expect(await draw(["SE"])).toBe(3);
    expect(await latest("SE")).toMatchObject({ version: "v002", notTurned: true });

    // Pointing the same way as the picture is what was asked for here.
    comfy.cutouts = [left];
    expect(await draw(["SW"])).toBe(1);
    expect((await latest("SW")).notTurned).toBeUndefined();
    await c.close();
  });

  it("hold a pose, play another action backwards, and draw a climbing pose first", async () => {
    const c = await connect();
    await start(c);
    await waitJob(c, (await call(c, "sprite_views", { name: "smith", directions: ["N"] })).data.jobId);
    await call(c, "sprite_review", { name: "smith", direction: "N", version: "v001", status: "approved" });
    const animate = async (action: string, more = {}) => waitJob(c, (await call(c, "sprite_animate", { name: "smith", action, directions: ["N"], ...more })).data.jobId);
    const cell = async (action: string) => (await call(c, "sprite_get", { name: "smith" })).data.cells[action].N.at(-1);

    // Closing needs an approved opening first.
    expect(await call(c, "sprite_animate", { name: "smith", action: "close", directions: ["N"] })).toMatchObject({ isError: true, data: expect.stringMatching(/no approved open for N/) });

    // Opening ends in a pose of its own; the others go back to the first picture.
    expect((await animate("open", { frames: 6 })).state).toBe("done");
    expect((comfy.prompts.at(-1) as any).cond.inputs.end_image).toBeUndefined();
    const open = await cell("open");
    expect(open.frames).toHaveLength(6);
    // The last frame is the pose it stays in: the figure stops moving at frame 46.
    expect(open.frames.at(-1)).toBeGreaterThanOrEqual(45);
    await animate("use");
    expect((comfy.prompts.at(-1) as any).cond.inputs.end_image).toEqual(["load", 0]);

    // Backwards: the same frames in the other order, and nothing sent to ComfyUI.
    await call(c, "sprite_review", { name: "smith", action: "open", direction: "N", version: "v001", status: "approved" });
    const sent = comfy.prompts.length;
    expect(await animate("close", { frames: 6, count: 3 })).toMatchObject({ state: "done", result: { made: ["close N v001"] } });
    expect(comfy.prompts).toHaveLength(sent);
    const close = await cell("close");
    expect(close).toMatchObject({ reversed: "open v001", frames: open.frames.map((i: number) => 48 - i).reverse() });
    const pixels = async (url: string) => sharp(Buffer.from(await (await file(url)).arrayBuffer())).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const a = await pixels(open.strip), b = await pixels(close.strip), size = a.info.height;
    const cut = (p: typeof a, i: number) => sharp(p.data, { raw: { width: p.info.width, height: size, channels: 4 } }).extract({ left: i * size, top: 0, width: size, height: size }).raw().toBuffer();
    expect((await cut(a, 5)).equals(await cut(b, 0))).toBe(true);
    // Another number of frames is picked again from the reversed clip.
    await animate("close", { frames: 4 });
    expect((await cell("close")).frames).toHaveLength(4);

    // Climbing: the pose picture first, and the clip starts from it.
    const before = comfy.prompts.length;
    expect((await animate("ladder-up")).state).toBe("done");
    const climb = comfy.prompts.slice(before) as any[];
    expect(climb[0].prompt.inputs.prompt).toMatch(/climbing up/);
    expect(climb[1].load.inputs.image).toMatch(/start-N-0/);
    await c.close();
  });

  it("need a detail for do-something, and models on the disk", async () => {
    const c = await connect();
    await start(c);
    await waitJob(c, (await call(c, "sprite_views", { name: "smith", directions: ["S"] })).data.jobId);
    await call(c, "sprite_review", { name: "smith", direction: "S", version: "v001", status: "approved" });
    const vague = await fetch(`${base()}/api/sprites/smith/animate`, { method: "POST", headers: auth, body: JSON.stringify({ action: "do-something", directions: ["S"] }) });
    expect(vague.status).toBe(400);
    const done = await waitJob(c, (await call(c, "sprite_animate", { name: "smith", action: "do-something", directions: ["S"], frames: 5, detail: "hammers on an anvil" })).data.jobId);
    expect(done.state).toBe("done");
    const [cell] = (await call(c, "sprite_get", { name: "smith" })).data.cells["do-something"].S;
    expect(cell.seam).toBeUndefined();
    expect(cell.frames).toEqual([...new Set<number>(cell.frames)].sort((a, b) => a - b));
    await fs.rm(path.join(tmp, "models/diffusion_models/wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors"));
    expect((await call(c, "sprite_animate", { name: "smith", action: "move", directions: ["S"] })).data).toMatch(/make models-animate/);
    await c.close();
  });
});

describe("custom and later sprite actions", () => {
  const ready = async (c: Client) => {
    await sharp({ create: { width: 400, height: 600, channels: 3, background: "#777777" } }).png().toBuffer()
      .then((body) => fetch(`${base()}/references/hero-picture`, { method: "PUT", headers: auth, body }));
    await call(c, "sprite_create", { name: "hero", source: "hero-picture", description: "a tall hero" });
    await waitJob(c, (await call(c, "sprite_views", { name: "hero", directions: ["S"] })).data.jobId);
    await call(c, "sprite_review", { name: "hero", direction: "S", version: "v001", status: "approved" });
  };
  const animate = async (c: Client, args: Record<string, unknown>) => {
    const r = await call(c, "sprite_animate", { name: "hero", directions: ["S"], ...args });
    if (r.isError) throw new Error(String(r.data));
    return waitJob(c, r.data.jobId);
  };
  const lastGraph = () => comfy.prompts.at(-1) as any;

  it("keep labelled actions apart, each with its own cells, ending and sheet", async () => {
    const c = await connect();
    await ready(c);
    await animate(c, { action: "do-something", detail: "waves" });
    expect(await animate(c, { action: "do-something", label: "hammer", loop: true, detail: "hammers on an anvil" })).toMatchObject({ state: "done", result: { made: ["do-something.hammer S v001"] } });
    expect(lastGraph().cond.inputs.end_image).toEqual(["load", 0]);
    await animate(c, { action: "do-something", label: "kneel", stays: true, detail: "kneels down" });
    expect(lastGraph().cond.inputs.end_image).toBeUndefined();

    let set = (await call(c, "sprite_get", { name: "hero" })).data;
    expect(Object.keys(set.cells)).toEqual(["do-something", "do-something.hammer", "do-something.kneel"]);
    expect(set.actions["do-something.hammer"]).toBe("Do something: hammer");
    expect(set.cells["do-something.hammer"].S[0]).toMatchObject({ loop: true, seam: expect.any(Number) });
    expect(set.cells["do-something"].S[0].seam).toBeUndefined();

    const row = { name: "hero", action: "do-something", label: "hammer", direction: "S" };
    expect((await call(c, "sprite_reframe", { ...row, version: "v001", count: 5 })).data).toEqual({ version: "v002" });
    set = (await call(c, "sprite_review", { ...row, version: "v002", status: "approved" })).data;
    // A re-picked loop is still picked as a loop, and approving it leaves the other rows alone.
    expect(set.cells["do-something.hammer"].S[1]).toMatchObject({ status: "approved", seam: expect.any(Number) });
    expect(set.cells["do-something"].S[0].status).toBe("new");
    expect(Object.keys(set.sheets)).toEqual(["do-something.hammer"]);
    const sheet: any = await (await fetch(`${base()}/sprites/hero/sheets/do-something.hammer.json`, { headers: auth })).json();
    expect(sheet.meta.forge).toMatchObject({ action: "do-something.hammer", loop: true });
    expect(sheet.meta.frameTags[0]).toEqual({ name: "do-something.hammer-S", from: 0, to: 4, direction: "forward" });
    for (const f of ["sheets/do-something.hammer.png", "cells/do-something.hammer/S/v002/strip.png"]) expect((await fetch(`${base()}/sprites/hero/${f}`, { headers: auth })).status, f).toBe(200);
    expect((await fetch(`${base()}/sprites/hero/sheets/do-something...json`, { headers: auth })).status).toBe(400);
    expect((await call(c, "sprite_list")).data[0]).toMatchObject({ approvedCells: ["do-something.hammer S"], waitingForReview: ["do-something S", "do-something.kneel S"] });

    for (const bad of [{ action: "move", label: "hammer" }, { action: "move", loop: true }, { action: "do-something", detail: "waves", loop: true, stays: true }, { action: "do-something", detail: "waves", label: "../up" }]) {
      expect((await call(c, "sprite_animate", { name: "hero", directions: ["S"], ...bad })).isError, JSON.stringify(bad)).toBe(true);
    }
    await c.close();
  });

  it("loop an idle over its whole clip, return from damage, and stay down after death", async () => {
    const c = await connect();
    await ready(c);
    const cell = async (action: string) => (await call(c, "sprite_get", { name: "hero" })).data.cells[action].S[0];
    await animate(c, { action: "idle", frames: 6 });
    expect(await cell("idle")).toMatchObject({ frames: [0, 8, 16, 24, 32, 40], frameMs: 500 });
    await animate(c, { action: "damage" });
    expect(lastGraph().cond.inputs.end_image).toEqual(["load", 0]);
    await animate(c, { action: "death" });
    expect(lastGraph().cond.inputs.end_image).toBeUndefined();
    expect((await cell("death")).frames.at(-1)).toBeGreaterThanOrEqual(45);
    await c.close();
  });
});

describe("a caller's own id", () => {
  it("gives back the job already made, whatever became of it, and refuses another request", async () => {
    const c = await connect();
    const ask = (extra = {}) => call(c, "generate_image", image("once", { clientRef: "job-17", ...extra }));
    const [a, b] = await Promise.all([ask(), ask()]);
    expect(a.data.jobId).toBe(b.data.jobId);
    expect((await waitJob(c, a.data.jobId)).clientRef).toBe("job-17");
    expect((await ask()).data).toMatchObject({ jobId: a.data.jobId, state: "done", seed: a.data.seed });
    expect(await ask({ prompt: "a tin beetle" })).toMatchObject({ isError: true, data: expect.stringMatching(/asked for something else/) });
    expect((await fetch(`${base()}/api/jobs/image`, { method: "POST", headers: auth, body: JSON.stringify(image("other", { clientRef: "job-17" })) })).status).toBe(409);
    expect((await call(c, "asset_list")).data[0].versions).toHaveLength(1);

    // It is remembered over a restart, and another caller's ids are separate.
    await svc!.close();
    svc = await startService(env());
    const again = await connect();
    expect((await call(again, "generate_image", image("once", { clientRef: "job-17" }))).data.jobId).toBe(a.data.jobId);
    const other = await requestClient.run("192.168.0.9", () => svc!.forge.submitImage(ImageRequest.parse(image("once", { clientRef: "job-17" }))));
    expect(other.id).not.toBe(a.data.jobId);
    expect((await call(again, "job_list", { clientRef: "job-17" })).data).toMatchObject({ total: 2, jobs: [{ id: other.id }, { id: a.data.jobId }] });
    await waitJob(again, other.id);
    await again.close();
  });
});

describe("long lists", () => {
  it("send one part with a total when asked, and keep their older shape otherwise", async () => {
    const c = await connect();
    for (const name of ["s2-a", "s2-b", "s2-c", "forge-s2-x"]) await waitJob(c, (await call(c, "generate_image", image(name))).data.jobId);
    expect((await call(c, "asset_list")).data).toHaveLength(4);
    const page = (await call(c, "asset_list", { prefix: "s2-", limit: 2, offset: 1 })).data;
    expect(page).toMatchObject({ total: 3, offset: 1, limit: 2 });
    expect(page.assets.map((a: any) => a.name)).toEqual(["s2-b", "s2-c"]);
    expect((await call(c, "job_list", { limit: 3 })).data).toHaveLength(3);
    const jobs = (await call(c, "job_list", { prefix: "s2-", limit: 1 })).data;
    expect(jobs).toMatchObject({ total: 3, limit: 1, jobs: [{ request: { name: "s2-c" } }] });
    for (const name of ["s2-hero", "hero"]) await call(c, "sprite_create", { name, source: "s2-a@v001", description: "a hero" });
    expect((await call(c, "sprite_list")).data).toHaveLength(2);
    expect((await call(c, "sprite_list", { prefix: "s2-" })).data).toMatchObject({ total: 1, sprites: [{ name: "s2-hero" }] });
    await c.close();
  });
});

describe("text in the caller's shape", () => {
  const schema = { type: "object", required: ["body"], additionalProperties: false, properties: { body: { type: "string" } } };

  it("follows the instruction and keeps the input apart", async () => {
    const c = await connect();
    const r = await call(c, "text_generate", { instruction: "Sort the creature.", input: "a wolf", schema });
    expect(r.data).toEqual({ body: "drafted body" });
    expect(llm.requests[0]).toMatchObject({ model: "writer", messages: [{ content: expect.stringMatching(/^Sort the creature\./) }, { content: "a wolf" }] });
    await c.close();
  });

  it("refuses a bad schema, and an answer that doesn't fit it", async () => {
    const c = await connect();
    const ask = (s: unknown) => call(c, "text_generate", { instruction: "Sort the creature.", schema: s });
    expect((await ask({ type: "array" })).isError).toBe(true);
    expect((await ask({ ...schema, description: "x".repeat(8000) })).isError).toBe(true);
    expect(await ask({ ...schema, properties: { body: { $ref: "https://example.com/x.json" } } })).toMatchObject({ isError: true, data: expect.stringMatching(/schema can't be used/) });
    expect(llm.requests).toHaveLength(0);
    expect(await ask({ ...schema, properties: { body: { enum: ["blob", "quadruped"] } } })).toMatchObject({ isError: true, data: expect.stringMatching(/doesn't follow the schema/) });
    await c.close();
  });
});

describe("card leases", () => {
  const post = async (path: string, body = {}) => (await fetch(`${base()}/api/${path}`, { method: "POST", headers: auth, body: JSON.stringify(body) })).json() as Promise<any>;
  const until = async (id: string, states: string[]) => {
    for (let i = 0; i < 100; i++) {
      const job: any = await (await fetch(`${base()}/api/jobs/${id}`, { headers: auth })).json();
      if (states.includes(job.state)) return job;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`job ${id} never got to ${states}`);
  };

  it("lend the card to another service in turn, and hold other jobs until it is given back", async () => {
    const c = await connect();
    const lease = await post("leases", { name: "camera" });
    await until(lease.id, ["running"]);
    expect(comfy.frees).toBeGreaterThan(0);
    const picture = (await call(c, "generate_image", image("waits"))).data.jobId;
    await post(`leases/${lease.id}/beat`);
    await new Promise((r) => setTimeout(r, 400));
    expect((await call(c, "job_get", { jobId: picture })).data.state).toBe("queued");
    await post(`leases/${lease.id}/release`);
    expect((await until(lease.id, ["done"])).type).toBe("vision");
    expect((await waitJob(c, picture)).state).toBe("done");
    // Released while still waiting: it ends as soon as its turn comes.
    const [first, second] = [await post("leases", { name: "one" }), await post("leases", { name: "two" })];
    await until(first.id, ["running"]);
    await post(`leases/${second.id}/release`);
    await post(`leases/${first.id}/release`);
    await until(second.id, ["done"]);
    expect((await fetch(`${base()}/api/leases/${picture}/release`, { method: "POST", headers: auth })).status).toBe(404);
    await c.close();
  });

  it("take the card back from a holder that went silent, and can be cancelled", async () => {
    await svc.close();
    svc = await startService(env({ FORGE_LEASE_SILENCE_MS: "600" }));
    const silent = await post("leases", { name: "crashed" });
    expect(await until(silent.id, ["failed"])).toMatchObject({ error: expect.stringMatching(/stopped answering/) });
    const other = await post("leases", { name: "stopped by hand" });
    await until(other.id, ["running"]);
    await post(`jobs/${other.id}/cancel`);
    expect((await until(other.id, ["cancelled"])).state).toBe("cancelled");
  });
});

describe("text models", () => {
  const lore = { name: "brass-quarter", title: "The Brass Quarter", kind: "place", text: "Smoke, copper roofs and the Guild of Gears." };

  it("expand a short idea into different long prompts, with the lore when asked", async () => {
    const c = await connect();
    expect((await call(c, "lore_write", lore)).isError).toBe(false);
    const { data, isError } = await call(c, "expand_prompt", { type: "image", prompt: "goblin mechanic", kind: "character", count: 2, useLore: true });
    expect(isError, String(data)).toBe(false);
    expect(data.prompts).toHaveLength(2);
    expect(data.prompts[0]).toMatch(/^goblin mechanic, imagined detail number \d+, under a cold forge light\.$/);
    expect(new Set(data.prompts).size).toBe(2);
    expect(llm.requests.every((r) => r.model === "writer")).toBe(true);
    expect(llm.requests[0]!.messages[0]!.content).toContain("The Brass Quarter");
    expect(llm.requests[1]!.messages[1]!.content).toContain("Already written");
    await c.close();
  });

  it("give every version of an imagine job its own prompt, kept in its record, and log the tokens", async () => {
    const c = await connect();
    const job = await waitJob(c, (await call(c, "generate_image", image("dreamt", { count: 2, imagine: true }))).data.jobId);
    expect(job.state, job.error).toBe("done");
    const records = await Promise.all(["v001", "v002"].map(async (v) => (await call(c, "asset_get", { name: "dreamt", version: v })).data.record));
    expect(records[0].prompt).toMatch(/^a brass beetle, imagined detail number \d+/);
    expect(records[0].prompt).not.toBe(records[1].prompt);
    expect(records[0].shortPrompt).toBe("a brass beetle");
    const sent = comfy.prompts.map((p: any) => p.prompt.inputs.text);
    expect(sent).toEqual(records.map((r) => r.prompt));

    const u = await (await fetch(`${base()}/api/usage?days=0`, { headers: auth })).json();
    const writer = u.models.find((m: any) => m.model === "Qwen3-VL 8B");
    expect(writer).toMatchObject({ device: "processor", runs: 2, loads: 1, tokensIn: 200, tokensOut: 80 });
    expect(u.totals).toMatchObject({ tokensOut: 80 });
    expect(u.totals.gpuSeconds).toBeLessThan(u.totals.gpuSeconds + u.totals.textSeconds + 1);
    await c.close();
  });

  it("keep lore: write, replace with history, imagine a new entry in the queue, and remove from the web page", async () => {
    const c = await connect();
    await call(c, "lore_write", lore);
    await call(c, "lore_write", { ...lore, text: "Rebuilt after the fire." });
    expect((await call(c, "lore_get", { name: lore.name })).data).toMatchObject({ text: "Rebuilt after the fire.", source: "owner" });
    const history = await fs.readFile(path.join(tmp, "data/lore/history/brass-quarter.jsonl"), "utf8");
    expect(history).toContain("Guild of Gears");

    const taken = await call(c, "lore_imagine", { name: lore.name, title: "Again", kind: "place", request: "more" });
    expect(taken.isError).toBe(true);
    expect(taken.data).toMatch(/already exists/);

    const jobId = (await call(c, "lore_imagine", { name: "rust-saint", title: "The Rust Saint", kind: "character", request: "a patron of broken engines", length: "short" })).data.jobId;
    const done = await waitJob(c, jobId);
    expect(done.state, done.error).toBe("done");
    expect(done.result).toEqual({ lore: "rust-saint" });
    expect(llm.requests.at(-1)!.model).toBe("lore");
    expect(llm.requests.at(-1)!.messages[0]!.content).toContain("Rebuilt after the fire.");
    const entry = (await call(c, "lore_get", { name: "rust-saint" })).data;
    expect(entry).toMatchObject({ title: "The Rust Saint", kind: "character", source: "imagined", jobId });
    expect((await call(c, "lore_list")).data.map((e: any) => e.name)).toEqual(["brass-quarter", "rust-saint"]);

    expect((await fetch(`${base()}/api/lore/rust-saint`, { method: "DELETE", headers: auth })).status).toBe(200);
    expect((await fetch(`${base()}/api/lore/rust-saint`, { headers: auth })).status).toBe(404);
    expect((await fetch(`${base()}/api/lore/brass-quarter`, { method: "DELETE", headers: { ...auth, Origin: "http://evil.example" } })).status).toBe(403);
    await c.close();
  });

  it("refuse imagine plainly when the text model server is down", async () => {
    await svc!.close();
    svc = await startService(env({ LLM_URL: "http://127.0.0.1:9" }));
    const c = await connect();
    const r = await call(c, "generate_image", image("nope", { imagine: true }));
    expect(r.isError).toBe(true);
    expect(r.data).toMatch(/text model server/);
    expect((await call(c, "generate_image", image("fine"))).isError).toBe(false);
    const s = (await call(c, "service_status")).data;
    expect(s.textModels.running).toBe(false);
    expect(s.available).not.toContain("text");
    await c.close();
  });
});

describe("admin panel", () => {
  const ADMIN = "a".repeat(20) + randomBytes(24).toString("base64url");
  const names: Record<string, string[]> = { "game-pc.lan": ["192.168.1.231"], "outside.example": ["93.184.216.34"] };
  const fakeDns = async (name: string) => { if (!names[name]) throw new Error("ENOTFOUND"); return names[name]!; };
  const newAccess = () => new Access({ host: "192.168.0.217", receivers: ["192.168.0.247"], webReceivers: [], dataDir: path.join(tmp, "data") }, fakeDns);

  it("adds IPs and computer names that apply at once, keeps them across restarts, and never removes .env entries", async () => {
    const access = newAccess();
    await access.start();
    await access.add("mcp", "Game-PC.lan", "game computer");
    await access.add("web", "192.168.0.55", "");
    expect(access.allowed("192.168.1.231", "/mcp")).toBe(true);
    expect(access.allowed("192.168.0.55", "/ui/")).toBe(true);
    expect(access.allowed("192.168.0.55", "/mcp")).toBe(false);
    expect(access.view().mcp.find((r) => r.value === "game-pc.lan")).toMatchObject({ source: "panel", note: "game computer", addresses: ["192.168.1.231"], firewall: ["192.168.1.231"] });

    await access.add("mcp", "outside.example", "");
    await access.add("mcp", "missing.lan", "");
    const rows = access.view().mcp;
    expect(rows.find((r) => r.value === "outside.example")).toMatchObject({ addresses: [], error: expect.stringMatching(/public/) });
    expect(rows.find((r) => r.value === "missing.lan")).toMatchObject({ addresses: [], error: expect.stringMatching(/can't be found/) });
    expect(access.allowed("93.184.216.34", "/mcp")).toBe(false);

    await expect(access.add("mcp", "8.8.8.8", "")).rejects.toThrow(/not a home-network address/);
    await expect(access.add("mcp", "bad name!", "")).rejects.toThrow(/neither an IP address nor a computer name/);
    await expect(access.add("mcp", "192.168.0.247", "")).rejects.toThrow(/already in this list/);
    await expect(access.remove("mcp", "192.168.0.247")).rejects.toThrow(/comes from .env/);
    access.stop();

    const again = newAccess();
    await again.start();
    expect(again.allowed("192.168.1.231", "/mcp")).toBe(true);
    await again.remove("mcp", "game-pc.lan");
    expect(again.allowed("192.168.1.231", "/mcp")).toBe(false);
    expect(again.isThisComputer("192.168.0.217")).toBe(true);
    expect(again.isThisComputer("192.168.0.247")).toBe(false);
    again.stop();
  });

  it("needs ADMIN_TOKEN on top of the usual token, and lets added names reach the service", async () => {
    await svc!.close();
    svc = await startService(env({ ADMIN_TOKEN: ADMIN }));
    const admin = (path: string, init: RequestInit = {}, key = ADMIN) =>
      fetch(`${base()}${path}`, { ...init, headers: { ...auth, "Content-Type": "application/json", "X-Forge-Admin": key, ...(init.headers ?? {}) } });
    expect(await (await fetch(`${base()}/api/admin`, { headers: auth })).json()).toMatchObject({ thisComputer: true, configured: true });
    expect((await fetch(`${base()}/api/admin/access`, { headers: auth })).status).toBe(403);
    const wrong = await admin("/api/admin/access", {}, "wrong");
    expect(wrong.status).toBe(403);
    expect((await wrong.json()).error).toMatch(/Wrong admin password/);

    const viaName = () => new Promise<number>((resolve, reject) => {
      http.get({ host: "127.0.0.1", port: svc!.port, path: "/api/status", headers: { ...auth, Host: `forge.home:${svc!.port}` } }, (r) => { r.resume(); resolve(r.statusCode!); }).on("error", reject);
    });
    expect(await viaName()).toBe(403);
    const added = await admin("/api/admin/access", { method: "POST", body: JSON.stringify({ list: "hostnames", value: "forge.home" }) });
    expect(added.status).toBe(200);
    expect((await added.json()).lists.hostnames.map((r: any) => r.value)).toContain("forge.home");
    expect(await viaName()).toBe(200);

    const removed = await admin("/api/admin/access/remove", { method: "POST", body: JSON.stringify({ list: "hostnames", value: "forge.home" }) });
    expect(removed.status).toBe(200);
    expect(await viaName()).toBe(403);
    const refused = await admin("/api/admin/access", { method: "POST", body: JSON.stringify({ list: "mcp", value: "8.8.8.8" }) });
    expect(refused.status).toBe(400);
  });

  it("gives each person a token that can be limited, regenerated and revoked", async () => {
    await svc!.close();
    svc = await startService(env({ ADMIN_TOKEN: ADMIN }));
    const admin = (p: string, body: unknown = {}, headers: Record<string, string> = { "X-Forge-Admin": ADMIN }) =>
      fetch(`${base()}/api/admin/${p}`, { method: "POST", headers: { ...auth, "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    const status = async (token: string, p = "/api/status") => (await fetch(base() + p, { headers: { Authorization: `Bearer ${token}` } })).status;

    expect((await admin("tokens", { name: "Ana", access: "mcp" }, {})).status).toBe(403);
    const made = await admin("tokens", { name: "Ana", access: "mcp", address: "192.168.0.61" });
    expect(made.status).toBe(200);
    const ana = await made.json() as any;
    expect(ana.issued.token).toMatch(/^forge_[A-Za-z0-9_-]{43}$/);
    expect(ana.lists.mcp.find((r: any) => r.value === "192.168.0.61")).toMatchObject({ note: "Ana", source: "panel" });
    const web = (await (await admin("tokens", { name: "Web person", access: "web" })).json() as any).issued;

    // Bad requests make neither a token nor a list entry.
    for (const bad of [{ name: "ana", access: "mcp" }, { name: "  ", access: "mcp" }, { name: "X", access: "all" }, { name: "Y", access: "mcp", address: "8.8.8.8" }]) {
      expect((await admin("tokens", bad)).status, JSON.stringify(bad)).toBe(400);
    }

    const c = await connect(false, ana.issued.token);
    await waitJob(c, (await call(c, "generate_image", image("by-ana"))).data.jobId);
    const rows = (await (await fetch(`${base()}/api/actions?hours=1&search=ana`, { headers: auth })).json() as any).actions;
    expect(rows.find((r: any) => r.target === "by-ana")).toMatchObject({ user: "Ana", source: "mcp" });
    expect(await status(web.token)).toBe(200);
    expect(await status(web.token, "/mcp")).toBe(403);
    // A person's token alone does not open the admin panel.
    expect((await fetch(`${base()}/api/admin/access`, { headers: { Authorization: `Bearer ${ana.issued.token}` } })).status).toBe(403);

    const listed = await (await fetch(`${base()}/api/admin/access`, { headers: { ...auth, "X-Forge-Admin": ADMIN } })).json() as any;
    expect(listed.tokens.map((t: any) => t.name)).toEqual(["Ana", "Web person"]);
    expect(listed.tokens[0].lastUsedAt).toBeTruthy();
    const again = (await (await admin(`tokens/${ana.issued.id}/regenerate`)).json() as any).issued;
    expect([await status(ana.issued.token), await status(again.token)]).toEqual([401, 200]);
    expect((await admin(`tokens/${web.id}/revoke`)).status).toBe(200);
    expect(await status(web.token)).toBe(401);
    await c.close();

    // Survives a restart, and neither file holds a token in plain text.
    await svc!.close(); svc = await startService(env({ ADMIN_TOKEN: ADMIN }));
    expect([await status(again.token), await status(ana.issued.token), await status(web.token), await status(TOKEN)]).toEqual([200, 401, 401, 200]);
    const file = path.join(tmp, "data/tokens.json");
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
    for (const f of [file, path.join(tmp, "data/actions.jsonl")]) {
      const text = await fs.readFile(f, "utf8");
      for (const t of [ana.issued.token, again.token, web.token]) expect(text).not.toContain(t);
    }
    expect(listed.tokens[0].hash).toBeUndefined();
  });

  it("is off without ADMIN_TOKEN", async () => {
    expect(await (await fetch(`${base()}/api/admin`, { headers: auth })).json()).toMatchObject({ thisComputer: true, configured: false });
    const r = await fetch(`${base()}/api/admin/access`, { headers: { ...auth, "X-Forge-Admin": "x" } });
    expect(r.status).toBe(503);
    expect((await r.json()).error).toMatch(/make token/);
  });
});

describe("concepts", () => {
  const concepts = async (method: string, p = "", body?: unknown, headers: Record<string, string> = auth) => {
    const r = await fetch(`${base()}/api/concepts${p}`, { method, headers: { "Content-Type": "application/json", ...headers }, body: body && JSON.stringify(body) });
    return { status: r.status, data: await r.json() as any };
  };
  const restart = async () => { await svc!.close(); svc = await startService(env()); };
  const texts = { title: "Mole Quest!", world: "a puzzle game about moles", image: "chalk drawing", figures: "side view", maps: "chalk map", models: "clay toy" };

  it("shows a preview picture for every preset", async () => {
    const presets = (await concepts("GET")).data.concepts.filter((x: any) => x.preset);
    expect(presets.length).toBe(84);
    for (const { id } of presets) {
      const r = await fetch(`${base()}/ui/concept-${id}.webp`);
      expect([id, r.status, r.headers.get("content-type")]).toEqual([id, 200, "image/webp"]);
    }
  });

  it("start blank, so nothing is added to a prompt or told to the text model", async () => {
    const c = await connect();
    await waitJob(c, (await call(c, "generate_image", image("plain"))).data.jobId);
    expect((comfy.prompts.at(-1) as any).prompt.inputs.text).toBe("a brass beetle");
    await waitJob(c, (await call(c, "generate_map", worldMap())).data.jobId);
    await waitJob(c, (await call(c, "generate_model", { name: "bolt", kind: "prop", prompt: "a bolt", detail: "low" })).data.jobId);
    expect(JSON.stringify(comfy.prompts)).not.toMatch(/fantasy illustration|hand-inked|dark-fantasy|forge-amber/);
    await call(c, "expand_prompt", { type: "image", prompt: "a lamp" });
    expect(llm.requests.at(-1)!.messages[0]!.content).toMatch(/^You write prompts for an image generator\.\n/);
    expect(JSON.stringify(llm.requests)).not.toMatch(/Fender/);
    expect((await call(c, "service_status")).data.concept).toMatchObject({ active: "blank", available: expect.arrayContaining([{ id: "forge-and-fender", title: "Forge & Fender" }]) });
    await c.close();
  });

  it("are chosen and written with the normal token, reach every kind of prompt, and outlive a restart", async () => {
    for (const [m, p] of [["GET", ""], ["POST", ""], ["POST", "/anime/use"], ["PUT", "/anime"], ["DELETE", "/anime"], ["POST", "/draft"]]) expect((await concepts(m!, p, undefined, {})).status, `${m} ${p}`).toBe(401);
    const made = (await concepts("POST", "", texts)).data;
    expect(made).toMatchObject({ active: "blank", selected: "mole-quest" });
    expect((await concepts("POST", "", { ...texts, title: "Кроти" })).data.selected).toBe("concept");
    expect((await concepts("POST", "/mole-quest/use")).data.active).toBe("mole-quest");
    await restart();

    const c = await connect();
    await waitJob(c, (await call(c, "generate_image", image("mole"))).data.jobId);
    expect((comfy.prompts.at(-1) as any).prompt.inputs.text).toBe("a brass beetle. side view. chalk drawing");
    await waitJob(c, (await call(c, "generate_image", image("bare", { useHouseStyle: false }))).data.jobId);
    expect((comfy.prompts.at(-1) as any).prompt.inputs.text).toBe("a brass beetle");
    const before = comfy.prompts.length;
    await waitJob(c, (await call(c, "generate_map", worldMap())).data.jobId);
    for (const p of comfy.prompts.slice(before) as any[]) expect(p.prompt.inputs.text).toContain("chalk map.");
    const at = comfy.prompts.length;
    await waitJob(c, (await call(c, "generate_model", { name: "bolt", kind: "prop", prompt: "a bolt", detail: "low" })).data.jobId);
    expect((comfy.prompts[at] as any).prompt.inputs.text).toContain("clay toy");
    await call(c, "expand_prompt", { type: "sound", prompt: "a lamp" });
    expect(llm.requests.at(-1)!.messages[0]!.content).toContain("making assets for a puzzle game about moles.");
    await c.close();
  });

  it("stay with the job that was asked for in them, and can be named per request", async () => {
    await concepts("POST", "", texts);
    comfy.delayMs = 400;
    const c = await connect();
    const first = (await call(c, "generate_image", image("first"))).data.jobId;
    const second = (await call(c, "generate_image", image("second", { kind: "prop" }))).data.jobId;
    const named = (await call(c, "generate_image", image("named", { kind: "prop", concept: "mole-quest" }))).data.jobId;
    await concepts("POST", "/anime/use");
    for (const id of [first, second, named]) await waitJob(c, id);
    const sent = comfy.prompts.map((p: any) => p.prompt.inputs.text);
    expect(sent.slice(-2)).toEqual(["a brass beetle", "a brass beetle. chalk drawing"]);
    expect((await call(c, "job_get", { jobId: second })).data.request.concept).toBe("blank");
    await waitJob(c, (await call(c, "generate_image", image("game", { concept: "forge-and-fender" }))).data.jobId);
    expect((comfy.prompts.at(-1) as any).prompt.inputs.text).toMatch(/^a brass beetle\. three-quarter view from slightly above, .*plain flat grey background\. hand-inked dark-fantasy game illustration, .*no logo$/);
    const unknown = await call(c, "generate_image", image("lost", { concept: "nowhere" }));
    expect([unknown.isError, unknown.data]).toEqual([true, expect.stringContaining("no concept named")]);
    await c.close();
  });

  it("can't lose the blank one, a preset or the one in use", async () => {
    const preset = (await concepts("GET")).data.concepts.find((x: any) => x.id === "anime");
    expect((await concepts("PUT", "/blank", texts)).status).toBe(400);
    expect((await concepts("DELETE", "/anime")).status).toBe(400);
    expect((await concepts("PUT", "/anime", { ...texts, title: "My anime" })).data.concepts.find((x: any) => x.id === "anime")).toMatchObject({ title: "My anime", preset: true, changed: true });
    expect((await concepts("DELETE", "/anime")).data.concepts.find((x: any) => x.id === "anime")).toEqual(preset);
    await concepts("POST", "", texts);
    await concepts("POST", "/mole-quest/use");
    expect((await concepts("DELETE", "/mole-quest")).data.error).toMatch(/in use/);
    await concepts("POST", "/blank/use");
    expect((await concepts("DELETE", "/mole-quest")).data.concepts.some((x: any) => x.id === "mole-quest")).toBe(false);
    expect((await concepts("PUT", "/nowhere", texts)).status).toBe(400);
    expect((await concepts("POST", "", { ...texts, colour: "red" })).status).toBe(400);
  });

  it("get a preview of their own, kept with the concept and out of the library", async () => {
    const c = await connect();
    const one = async (id: string) => (await concepts("GET")).data.concepts.find((x: any) => x.id === id);
    const picture = async (p: string, headers: Record<string, string> = auth) => { const r = await fetch(base() + p, { headers }); return [r.status, r.headers.get("content-type"), Buffer.from(await r.arrayBuffer())] as const; };
    await concepts("POST", "", texts);
    expect((await one("mole-quest")).picture).toBeUndefined();
    expect((await concepts("POST", "/mole-quest/preview", {}, {})).status).toBe(401);
    for (const id of ["blank", "anime", "nowhere"]) expect((await concepts("POST", `/${id}/preview`, {})).status, id).toBe(400);
    expect((await picture("/api/concepts/mole-quest/preview"))[0]).toBe(404);

    const asked = await concepts("POST", "/mole-quest/preview", {});
    expect([asked.status, asked.data.type]).toEqual([202, "concept"]);
    expect((await concepts("POST", "/mole-quest/preview", {})).data.id).toBe(asked.data.id);
    expect((await concepts("GET")).data.drawing).toEqual({ "mole-quest": asked.data.id });
    expect(await waitJob(c, asked.data.id)).toMatchObject({ state: "done", versions: [], result: { concept: "mole-quest" } });
    expect(comfy.prompts.map((p: any) => p.prompt.inputs.text)).toEqual([
      "a delivery courier carrying a backpack. side view. chalk drawing", "a small delivery van parked on a street. chalk drawing"]);
    expect((await call(c, "asset_list")).data).toEqual([]);

    await restart();
    const drawn = await one("mole-quest");
    expect(drawn).toMatchObject({ picture: expect.stringMatching(/^\/api\/concepts\/mole-quest\/preview\?v=[0-9a-f]{12}$/), pictureOld: false });
    const [status, type, data] = await picture(drawn.picture);
    expect([status, type]).toEqual([200, "image/webp"]);
    expect(await sharp(data).metadata()).toMatchObject({ width: 480, height: 240 });
    expect((await picture(drawn.picture, {}))[0]).toBe(401);
    await concepts("PUT", "/mole-quest", { ...texts, title: "Moles", world: "" });
    expect((await one("mole-quest")).pictureOld).toBe(false);
    await concepts("PUT", "/mole-quest", { ...texts, image: "ink" });
    expect((await one("mole-quest")).pictureOld).toBe(true);
    await concepts("DELETE", "/mole-quest");
    expect((await picture(drawn.picture))[0]).toBe(404);
  });

  it("give a changed preset its own preview until it is put back, and fail plainly when deleted meanwhile", async () => {
    const c = await connect();
    const anime = async () => (await concepts("GET")).data.concepts.find((x: any) => x.id === "anime");
    const { id: _, preset: _p, group: _g, changed: _c, picture: original, pictureOld: _o, ...now } = await anime();
    await concepts("PUT", "/anime", { ...now, image: "ink" });
    expect(await anime()).toMatchObject({ picture: original, pictureOld: true });
    await waitJob(c, (await concepts("POST", "/anime/preview", {})).data.id);
    expect(await anime()).toMatchObject({ picture: expect.stringContaining("/api/concepts/anime/preview"), pictureOld: false });
    await concepts("DELETE", "/anime");
    expect(await anime()).toMatchObject({ picture: original, pictureOld: false });

    await concepts("POST", "", texts);
    const { id } = (await concepts("POST", "/mole-quest/preview", {})).data;
    await concepts("DELETE", "/mole-quest");
    expect(await waitJob(c, id)).toMatchObject({ state: "failed", error: expect.stringMatching(/was deleted/) });
    await c.close();
  });

  it("can be read, added and changed over MCP, but not chosen, deleted, or changed when a preset", async () => {
    const c = await connect();
    const made = await call(c, "concept_create", texts);
    expect(made.data).toEqual({ id: "mole-quest", ...texts });
    expect((await call(c, "concept_update", { concept: "mole-quest", image: "ink drawing", world: "" })).data).toEqual({ id: "mole-quest", ...texts, image: "ink drawing", world: "" });
    expect((await call(c, "concept_get", { concept: "mole-quest" })).data).toMatchObject({ image: "ink drawing", figures: "side view" });
    expect((await call(c, "concept_get")).data.id).toBe("blank");
    expect((await call(c, "concept_list")).data).toEqual(expect.arrayContaining([
      { id: "blank", title: "Blank", inUse: true, preset: true }, { id: "anime", title: "Anime", inUse: false, preset: true, group: "Cartoon and comics" }, { id: "mole-quest", title: "Mole Quest!", inUse: false, preset: false }]));
    for (const id of ["anime", "blank"]) expect((await call(c, "concept_update", { concept: id, image: "x" })).data).toMatch(/is a preset/);
    expect((await call(c, "concept_update", { concept: "nowhere", image: "x" })).data).toMatch(/no concept named/);
    expect((await c.listTools()).tools.map((t) => t.name).filter((n) => n.startsWith("concept_")).sort()).toEqual(["concept_create", "concept_get", "concept_list", "concept_update"]);
    await waitJob(c, (await call(c, "generate_image", image("inked", { concept: "mole-quest" }))).data.jobId);
    expect((comfy.prompts.at(-1) as any).prompt.inputs.text).toBe("a brass beetle. side view. ink drawing");
    await c.close();
  });

  it("can be drafted or changed by the text model, without saving anything", async () => {
    const draft = await concepts("POST", "/draft", { request: "a calm game about lighthouses" });
    expect(draft.data).toEqual({ title: "drafted title", world: "drafted world", image: "drafted image, no text, no logo", figures: "drafted figures", maps: "drafted maps", models: "drafted models, no text, no logo" });
    expect(llm.requests.at(-1)!.messages[1]!.content).toContain("lighthouses");
    expect(llm.requests.at(-1)!.model).toBe("lore");
    await concepts("POST", "/draft", { request: "make it darker", current: texts, model: "writer" });
    expect(llm.requests.at(-1)!.model).toBe("writer");
    expect((await concepts("POST", "/draft", { request: "make it darker", model: "huge" })).status).toBe(400);
    expect(llm.requests.at(-1)!.messages[1]!.content).toMatch(/chalk drawing[\s\S]*make it darker/);
    expect((await concepts("GET")).data.concepts.some((x: any) => x.title === "drafted title")).toBe(false);
  });
});

describe("automatic check", () => {
  it("explains every new version, over MCP and the web page, without touching its review status", async () => {
    const c = await connect();
    const id = (await call(c, "generate_image", image("checked", { transparent: true, kind: "prop" }))).data.jobId;
    const j = await waitJob(c, id);
    const { check } = j.versions[0];
    // The fake pictures are one flat colour.
    expect(check).toMatchObject({ verdict: "bad", summary: expect.stringContaining("one flat colour"), problems: expect.arrayContaining([expect.objectContaining({ code: "blank" })]) });
    expect((await call(c, "asset_check", { name: "checked", version: "v001" })).data).toEqual(check);
    const got = (await call(c, "asset_get", { name: "checked", version: "v001" })).data;
    expect([got.check, got.record.status]).toEqual([check, "new"]);
    expect((await call(c, "asset_list", { search: "checked" })).data[0].versions[0].check).toEqual({ verdict: check.verdict, problems: check.problems });
    const library = async (verdict: string) => (await (await fetch(`${base()}/api/library?check=${verdict}`, { headers: auth })).json() as any).total;
    expect([await library("bad"), await library("ok")]).toEqual([1, 0]);
    await call(c, "asset_mirror", { name: "checked", version: "v001" });
    expect((await call(c, "asset_get", { name: "checked", version: "v002" })).data.check.verdict).toBe("bad");

    const sound = (await call(c, "generate_sound", { name: "checked-sound", prompt: "steel hit", seconds: 1 })).data.jobId;
    expect((await waitJob(c, sound)).versions[0].check.summary.length).toBeGreaterThan(10);
    expect((await call(c, "asset_check", { name: "nothing", version: "v001" })).isError).toBe(true);
    await c.close();
  });

  it("catches up after a restart on versions made before it", async () => {
    let c = await connect();
    await waitJob(c, (await call(c, "generate_image", image("older"))).data.jobId);
    await c.close();
    await svc!.close();
    const file = path.join(tmp, "data/library/images/older/v001/check.json");
    await fs.rm(file);
    svc = await startService(env());
    await expect.poll(() => fs.access(file).then(() => true, () => false)).toBe(true);
    c = await connect();
    expect((await call(c, "asset_get", { name: "older", version: "v001" })).data.check.verdict).toBe("bad");
    await c.close();
  });

  it("uses rules the owner edits in the admin panel, at once and after a restart, until they are reset", async () => {
    await svc!.close();
    const key = "a".repeat(44);
    svc = await startService(env({ ADMIN_TOKEN: key }));
    const c = await connect();
    await waitJob(c, (await call(c, "generate_image", image("judged"))).data.jobId);
    await c.close();
    const admin = async (method: string, body?: unknown, headers: Record<string, string> = { "X-Forge-Admin": key }) => {
      const r = await fetch(`${base()}/api/admin/check-rules`, { method, headers: { ...auth, "Content-Type": "application/json", ...headers }, body: body && JSON.stringify(body) });
      return { status: r.status, data: await r.json() as any };
    };
    const now = async () => (await (await fetch(`${base()}/api/assets/judged/v001/check`, { headers: auth })).json() as any);
    for (const method of ["GET", "PUT", "DELETE"]) expect((await admin(method, method === "PUT" ? {} : undefined, {})).status).toBe(403);
    const first = (await admin("GET")).data;
    expect(first).toMatchObject({ own: false, totals: { ok: 0, warn: 0, bad: 1 } });
    expect(first.rules).toEqual(first.defaults);

    expect((await admin("PUT", { ...first.rules, blank: { ...first.rules.blank, text: "Nothing drawn." } })).data.own).toBe(true);
    expect((await now()).summary).toContain("Nothing drawn.");
    const refused = await admin("PUT", { blnk: {} });
    expect([refused.status, refused.data.error]).toEqual([400, expect.stringContaining("blnk")]);
    expect((await now()).summary).toContain("Nothing drawn.");

    await svc!.close(); svc = await startService(env({ ADMIN_TOKEN: key }));
    expect((await now()).summary).toContain("Nothing drawn.");
    expect((await admin("DELETE")).data).toMatchObject({ own: false });
    expect((await now()).summary).toContain("one flat colour");

    await svc!.close();
    await fs.writeFile(path.join(tmp, "data/check-rules.json"), "{ broken");
    svc = await startService(env({ ADMIN_TOKEN: key }));
    expect((await admin("GET")).data).toMatchObject({ own: false, error: expect.stringMatching(/can't be used/) });
  });
});

describe("ComfyUI off", () => {
  it("gives a plain message", async () => {
    await comfy.stop();
    try {
      const c = await connect();
      const g = await call(c, "generate_image", image("nope"));
      expect(g.isError).toBe(true);
      expect(g.data).toMatch(/ComfyUI is not running.*make comfy-up/);
      const s = await call(c, "service_status");
      expect(s.data.comfyui.running).toBe(false);
      expect(s.data.comfyui.message).toMatch(/not running/);
      await c.close();
    } finally {
      await comfy.start(comfy.port);
    }
  });
});

describe("versions", () => {
  it("are never replaced by a new generation", async () => {
    const c = await connect();
    await waitJob(c, (await call(c, "generate_image", image("keep", { seed: 1 }))).data.jobId);
    const dir = path.join(tmp, "data/library/images/keep");
    const before = await fs.readFile(path.join(dir, "v001/original.png"));
    const record = await fs.readFile(path.join(dir, "v001/record.json"), "utf8");
    await waitJob(c, (await call(c, "generate_image", image("keep", { seed: 999 }))).data.jobId);
    expect(await fs.readFile(path.join(dir, "v001/original.png"))).toEqual(before);
    expect(await fs.readFile(path.join(dir, "v001/record.json"), "utf8")).toBe(record);
    expect(await fs.readdir(dir)).toEqual(["v001", "v002"]);
    expect(Buffer.compare(before, await fs.readFile(path.join(dir, "v002/original.png")))).not.toBe(0);
    await c.close();
  });

  it("can be mirrored into a new version, leaving the source as it was", async () => {
    const c = await connect();
    await waitJob(c, (await call(c, "generate_image", image("teo", { seed: 4, transparent: true }))).data.jobId);
    await call(c, "asset_review", { name: "teo", version: "v001", status: "approved" });
    const dir = path.join(tmp, "data/library/images/teo");
    const lopsided = await sharp({ create: { width: 64, height: 32, channels: 3, background: "#000000" } })
      .composite([{ input: { create: { width: 8, height: 32, channels: 3, background: "#ff0000" } }, left: 0, top: 0 }]).png().toBuffer();
    await fs.writeFile(path.join(dir, "v001/original.png"), lopsided);
    const before = await fs.readFile(path.join(dir, "v001/record.json"), "utf8");

    const m = await call(c, "asset_mirror", { name: "teo", version: "v001" });
    expect(m.isError).toBe(false);
    expect(m.data).toMatchObject({ version: "v002", status: "new", mirroredFrom: "v001", seed: 4, secondsTaken: 0 });
    expect(m.data.jobId).toBeUndefined();
    expect(m.data.reviewedAt).toBeUndefined();
    expect(m.data.files).toEqual(["original.png", "transparent.png", "final.webp", "workflow.json", "record.json"]);
    for (const f of m.data.files) await fs.access(path.join(dir, "v002", f));

    const pixel = async (f: string, x: number) => [...(await sharp(path.join(dir, f)).removeAlpha().raw().toBuffer()).subarray(x * 3, x * 3 + 3)];
    expect(await pixel("v002/original.png", 63)).toEqual([255, 0, 0]);
    expect(await pixel("v002/original.png", 0)).toEqual([0, 0, 0]);
    expect(await fs.readFile(path.join(dir, "v001/original.png"))).toEqual(lopsided);
    expect(await fs.readFile(path.join(dir, "v001/record.json"), "utf8")).toBe(before);

    const web = await fetch(`${base()}/api/assets/teo/v002/mirror`, { method: "POST", headers: auth });
    expect(web.status).toBe(200);
    expect((await web.json()).version).toBe("v003");
    await c.close();
  });

  it("can't mirror maps, audio or versions that don't exist", async () => {
    await fs.mkdir(path.join(tmp, "data/library/sounds/clang/v001"), { recursive: true });
    await fs.writeFile(path.join(tmp, "data/library/sounds/clang/v001/record.json"), JSON.stringify({ name: "clang", type: "sound", files: [] }));
    const c = await connect();
    const sound = await call(c, "asset_mirror", { name: "clang", version: "v001" });
    expect(sound.isError).toBe(true);
    expect(sound.data).toMatch(/Only images can be mirrored/);
    expect(await fs.readdir(path.join(tmp, "data/library/sounds/clang"))).toEqual(["v001"]);
    expect((await call(c, "asset_mirror", { name: "nothing", version: "v001" })).isError).toBe(true);
    for (const name of ["../x", "A", ""]) expect((await call(c, "asset_mirror", { name, version: "v001" })).isError, name).toBe(true);
    await c.close();
  });

  it("keep a name to one asset type", async () => {
    await fs.mkdir(path.join(tmp, "data/library/sounds/clang/v001"), { recursive: true });
    const c = await connect();
    const g = await call(c, "generate_image", image("clang"));
    expect(g.isError).toBe(true);
    expect(g.data).toMatch(/already used by a sound/);
    await c.close();
  });
});

describe("reference uploads", () => {
  it("accept a real image and refuse files that only pretend to be one", async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#808080" } }).png().toBuffer();
    const ok = await fetch(`${base()}/references/teo-sketch`, { method: "PUT", headers: auth, body: new Uint8Array(png) });
    expect(ok.status).toBe(201);
    const fakes = [
      Buffer.from("this is text pretending to be a png"),
      Buffer.concat([png.subarray(0, 16), Buffer.alloc(200, 7)]),
      Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"),
      Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from("not really a jpeg")]),
    ];
    for (const f of fakes) {
      const r = await fetch(`${base()}/references/fake`, { method: "PUT", headers: auth, body: new Uint8Array(f) });
      expect(r.status).toBe(415);
    }
    const big = await fetch(`${base()}/references/big`, { method: "PUT", headers: auth, body: new Uint8Array(21 * 1024 * 1024) });
    expect(big.status).toBe(413);
    const changed = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#ff0000" } }).png().toBuffer();
    expect((await fetch(`${base()}/references/teo-sketch`, { method: "PUT", headers: auth, body: new Uint8Array(changed) })).status).toBe(409);
  });

  it("are used by generate_image, and so are earlier versions", async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#808080" } }).png().toBuffer();
    await fetch(`${base()}/references/sketch`, { method: "PUT", headers: auth, body: new Uint8Array(png) });
    const c = await connect();
    await waitJob(c, (await call(c, "generate_image", image("teo"))).data.jobId);
    const id = (await call(c, "generate_image", image("teo", { references: ["sketch", "teo@v001"] }))).data.jobId;
    expect((await waitJob(c, id)).state).toBe("done");
    const sent = comfy.prompts.at(-1)!;
    expect(Object.keys(sent)).toEqual(expect.arrayContaining(["ref1_load", "ref2_positive", "ref2_negative"]));
    expect((sent as any).guider.inputs.positive).toEqual(["ref2_positive", 0]);
    expect((await call(c, "asset_get", { name: "teo", version: "v002" })).data.record.references.map((r: any) => r.id)).toEqual(["sketch", "teo@v001"]);
    expect((await call(c, "generate_image", image("x", { references: ["missing"] }))).data).toMatch(/No uploaded reference/);
    await c.close();
  });
});

describe("review", () => {
  it("records the owner's decision", async () => {
    const c = await connect();
    await waitJob(c, (await call(c, "generate_image", image("judge"))).data.jobId);
    const r = await call(c, "asset_review", { name: "judge", version: "v001", status: "approved", note: "owner likes it" });
    expect(r.data.status).toBe("approved");
    const list = await call(c, "asset_list", { status: "approved" });
    expect(list.data[0].name).toBe("judge");
    await c.close();
  });
});

describe("3D models", () => {
  const make = (c: Client, extra: Record<string, unknown>) => call(c, "generate_model", { name: "anvil", kind: "prop", ...extra });

  it("draw every picture from the prompt first, then build the models", async () => {
    const c = await connect();
    const job = await waitJob(c, (await make(c, { prompt: "a rune anvil", detail: "low", count: 2, seed: 7 })).data.jobId);
    expect(job.state).toBe("done");
    const sent = comfy.prompts as any[];
    expect(sent.map((g) => (g.save.class_type === "SaveGLB" ? "model" : "picture"))).toEqual(["picture", "picture", "model", "model"]);
    expect(sent[0].prompt.inputs.text).toMatch(/^a rune anvil\. A single subject/);
    expect(sent[3].structure.inputs.seed).toBe(8);
    expect(sent[3].decimate.inputs.target_face_count).toBe(8000);
    const a = await call(c, "asset_get", { name: "anvil", version: "v002" });
    expect(a.data.record).toMatchObject({ type: "model", kind: "prop", seed: 8, mesh: { triangles: 2, vertices: 6, textureSize: 1024 } });
    expect(a.data.record.files).toEqual(expect.arrayContaining(["model.glb", "views.webp", "picture.png", "workflow.json", "workflow-picture.json"]));
    expect(a.data.record.models.map((m: any) => m.file)).toEqual(expect.arrayContaining(["diffusion_models/trellis_2_int8_convrot.safetensors", "clip_vision/dino_v3_vit_l.safetensors", "diffusion_models/flux-2-klein-4b-fp8.safetensors"]));
    const side = await sharp(Buffer.from(a.content.find((x) => x.type === "image")!.data, "base64")).metadata();
    expect(side.width! / side.height!).toBe(4);
    const card = await sharp(Buffer.from(await (await fetch(`${base()}/api/assets/anvil/v002/preview`, { headers: auth })).arrayBuffer())).metadata();
    expect(card.width).toBe(card.height);
    expect((await fetch(`${base()}/files/anvil/v002/model.glb`, { headers: auth })).headers.get("content-type")).toBe("model/gltf-binary");
    const usage: any = await (await fetch(`${base()}/api/usage?days=1`, { headers: auth })).json();
    expect(usage.models.find((m: any) => m.model === "TRELLIS.2 4B")).toMatchObject({ models3d: 2, images: 0 });
    await c.close();
  });

  it("start from a library picture, with Pixal3D when asked", async () => {
    const c = await connect();
    await waitJob(c, (await call(c, "generate_image", image("teo"))).data.jobId);
    const res = await fetch(`${base()}/api/jobs/model`, { method: "POST", headers: auth, body: JSON.stringify({ name: "teo-3d", kind: "character", picture: "teo@v001", model: "pixal3d", triangles: 5000 }) });
    expect(res.status).toBe(202);
    expect((await waitJob(c, ((await res.json()) as any).id)).state).toBe("done");
    expect(comfy.prompts.length).toBe(2);
    expect((comfy.prompts[1] as any).decimate.inputs.target_face_count).toBe(5000);
    const { record } = (await call(c, "asset_get", { name: "teo-3d", version: "v001" })).data;
    expect(record.references[0].id).toBe("teo@v001");
    expect(record.models.map((m: any) => m.file)).toEqual(expect.arrayContaining(["diffusion_models/pixal3d_int8_convrot.safetensors", "geometry_estimation/moge_2_vitl_normal_fp16.safetensors"]));
    await c.close();
  });

  it("step down to a coarser shape when a fine one doesn't fit on the card", async () => {
    const c = await connect();
    await waitJob(c, (await call(c, "generate_image", image("teo"))).data.jobId);
    comfy.oomTimes = 2;
    expect((await waitJob(c, (await make(c, { picture: "teo@v001", detail: "high" })).data.jobId)).state).toBe("done");
    expect((comfy.prompts.slice(1) as any[]).map((g) => g.remesh.inputs.resolution)).toEqual([768, 768, 512]);
    comfy.oomTimes = 2;
    expect((await waitJob(c, (await make(c, { picture: "teo@v001" })).data.jobId)).error).toMatch(/more memory than the graphics card has/);
    await c.close();
  });

  it("become print files that stand on the plate, and say when the shape has holes or loose pieces", async () => {
    // Two boxes side by side, 2 high in the model's own units, with Y up.
    const box = (x: number) => {
      const p = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [x + (i & 1), 2 * ((i >> 1) & 1), (i >> 2) & 1]);
      return [[0, 2, 1], [1, 2, 3], [4, 5, 6], [5, 7, 6], [0, 1, 4], [1, 5, 4], [2, 6, 3], [3, 6, 7], [0, 4, 2], [2, 4, 6], [1, 3, 5], [3, 7, 5]].map((t) => t.flatMap((i) => p[i]!));
    };
    const one = printFile(glbFile(box(0)), 80);
    expect(one.info).toEqual({ widthMm: 40, depthMm: 40, heightMm: 80, triangles: 12, closed: true, openEdges: 0, pieces: 1, hollows: 0 });
    expect(one.stl.length).toBe(84 + 12 * 50);
    const z: number[] = [], up: number[] = [];
    for (let n = 0; n < 12; n++) for (let k = 0; k < 3; k++) {
      z.push(one.stl.readFloatLE(84 + n * 50 + 12 + k * 12 + 8));
      if (z.at(-1) === 80 && k === 2 && z.slice(-3).every((v) => v === 80)) up.push(one.stl.readFloatLE(84 + n * 50 + 8));
    }
    expect([Math.min(...z), Math.max(...z)]).toEqual([0, 80]);
    expect(up).toEqual([1, 1]);
    expect(printFile(glbFile(box(0).slice(1)), 80).info).toMatchObject({ closed: false, openEdges: 3 });
    expect(printFile(glbFile([...box(0), ...box(3)]), 80).info).toMatchObject({ closed: true, pieces: 2, hollows: 0 });
    const inside = box(0).map((t) => { const s = t.map((v, i) => v / 2 + [0.25, 0.5, 0.25][i % 3]!); return [...s.slice(3, 6), ...s.slice(0, 3), ...s.slice(6)]; });
    expect(printFile(glbFile([...box(0), ...inside]), 80).info).toMatchObject({ closed: true, pieces: 1, hollows: 1 });

    const c = await connect();
    await waitJob(c, (await make(c, { prompt: "a rune anvil", detail: "print" })).data.jobId);
    expect((comfy.prompts[0] as any).prompt.inputs.text).toMatch(/flat round base/);
    const { data } = await call(c, "model_print", { name: "anvil", version: "v001", heightMm: 60 });
    expect(data.info.heightMm).toBe(60);
    expect(data.warnings[0]).toMatch(/holes/);
    const res = await fetch(`${base()}/api/assets/anvil/v001/print.stl?height=60`, { headers: auth });
    expect(res.headers.get("content-type")).toBe("model/stl");
    expect((await res.arrayBuffer()).byteLength).toBe(84 + data.info.triangles * 50);
    expect((await fetch(`${base()}/api/assets/anvil/v001/print.stl?height=0`, { headers: auth })).status).toBe(400);
    await c.close();
  });

  it("need one starting point and the model files, and fail plainly when nothing comes out", async () => {
    const c = await connect();
    for (const extra of [{}, { prompt: "an anvil", picture: "teo@v001" }]) expect((await make(c, extra)).data).toMatch(/either a prompt or a picture/);
    comfy.emptyMesh = true;
    expect((await waitJob(c, (await make(c, { prompt: "an anvil" })).data.jobId)).error).toMatch(/came out empty/);
    await fs.rm(path.join(tmp, "models/diffusion_models/trellis_2_int8_convrot.safetensors"));
    expect((await make(c, { prompt: "an anvil" })).data).toMatch(/make models-3d/);
    await c.close();
  });
});

describe("audio", () => {
  it("makes a sound effect in game formats, with a waveform preview", async () => {
    const c = await connect(true);
    const id = (await call(c, "generate_sound", { name: "wrench-hit", prompt: "steel wrench hits brass", seconds: 0.8, seed: 5 })).data.jobId;
    expect((await waitJob(c, id)).state).toBe("done");
    const a = await call(c, "asset_get", { name: "wrench-hit", version: "v001" });
    const r = a.data.record;
    expect(r.type).toBe("sound");
    expect(r.files).toEqual(expect.arrayContaining(["original.flac", "final.webm", "final.m4a", "waveform.png", "workflow.json", "record.json"]));
    expect(r.files).not.toContain("loop-test.webm");
    expect(r.seconds).toBeCloseTo(0.8, 1);
    expect(r.audio).toMatchObject({ channels: 1, sampleRate: 48000, loop: false });
    expect(r.audio.samplePeakDb).toBeLessThanOrEqual(-0.5);
    expect(a.content.some((x) => x.type === "image")).toBe(true);
    const sent = comfy.prompts.at(-1) as any;
    expect(sent.latent.inputs.seconds).toBeGreaterThanOrEqual(1);
    const webm = await fetch(`${base()}/files/wrench-hit/v001/final.webm`, { headers: auth });
    expect(webm.headers.get("content-type")).toBe("audio/webm");
    await c.close();
  });

  it("makes a looped instrumental track with a loop test file", async () => {
    const c = await connect();
    const id = (await call(c, "generate_music", { name: "forge-theme", prompt: "dark forge, anvils", seconds: 16, bpm: 120, loop: true, seed: 9 })).data.jobId;
    expect((await waitJob(c, id, 30000)).state).toBe("done");
    const r = (await call(c, "asset_get", { name: "forge-theme", version: "v001" })).data.record;
    expect(r.kind).toBe("loop");
    expect(r.files).toContain("loop-test.webm");
    expect(r.seconds).toBeCloseTo(16, 2);
    expect(r.audio).toMatchObject({ channels: 2, bpm: 120, key: "A minor", loop: true });
    const sent = comfy.prompts.at(-1) as any;
    expect(sent.prompt.inputs.tags).toBe("dark forge, anvils, instrumental");
    expect(sent.prompt.inputs.lyrics).toBe("[Instrumental]");
    await c.close();
  });

  it("fails plainly when the model returns too little to loop", async () => {
    comfy.audioSeconds = 3;
    const c = await connect();
    const id = (await call(c, "generate_music", { name: "short-loop", prompt: "drums", seconds: 30, loop: true })).data.jobId;
    const j = await waitJob(c, id, 30000);
    expect(j.state).toBe("failed");
    expect(j.error).toMatch(/too short to loop/);
    await c.close();
  });
});

describe("mixing", () => {
  it("lowers the music just before the voice, holds it between words, and lets it back slowly", () => {
    const rate = 1000, voice = { data: new Float32Array(3000), rate, channels: 1 };
    voice.data.fill(0.5, 0, 500); voice.data.fill(0.5, 800, 1500);
    const curve = speaking(voice, 2000, 8000);
    expect(curve[100]).toBe(0);
    expect(curve[180]).toBeGreaterThan(0);
    expect(Math.min(...curve.slice(200, 350))).toBe(1);
    expect(curve[400]).toBeGreaterThan(0.3);
    expect(curve[500]).toBe(0);
    expect(filled({ data: new Float32Array(2000), rate, channels: 2 }, false, 5000).data.length).toBe(10_000);
  });

  it("puts speech, music and sounds together, keeps the settings to use again, and refuses what doesn't fit", async () => {
    const c = await connect(true);
    const make = async (tool: string, args: Record<string, unknown>) => expect((await waitJob(c, (await call(c, tool, args)).data.jobId, 30000)).state).toBe("done");
    await make("generate_speech", { name: "tale", text: "The fire was low.\n\nThen somebody knocked.", voice: "an old man" });
    await make("generate_sound", { name: "knock", prompt: "a knock on an iron gate", seconds: 0.3 });
    await make("generate_sound", { name: "fire", prompt: "a crackling fire", seconds: 2, loop: true });
    await make("generate_music", { name: "night", prompt: "dark strings", seconds: 10 });
    const speech = (await call(c, "asset_get", { name: "tale", version: "v001" })).data.record;
    expect(speech.speech.parts).toMatchObject([{ paragraph: 1, start: 0, text: "The fire was low." }, { paragraph: 2, text: "Then somebody knocked." }]);
    expect(speech.speech.parts[1].start).toBeCloseTo(speech.speech.parts[0].seconds + 0.8, 1);

    const settings = { speech: "tale@v001", music: { from: "night@v001" }, sounds: [{ from: "fire@v001", level: -20, throughout: true }, { from: "knock@v001", paragraph: 2, offset: -0.5 }], leadIn: 2, leadOut: 3 };
    const { data } = await call(c, "audio_mix", { name: "tale-mix", ...settings });
    expect(data.record).toMatchObject({ type: "mix", version: "v001", status: "new", prompt: speech.prompt, audio: { channels: 2 }, mix: { duck: 8, music: { level: -8 }, sounds: [{ throughout: true }, { paragraph: 2, offset: -0.5, level: -10 }] } });
    expect(data.record.seconds).toBeCloseTo(speech.seconds + 5, 1);
    expect(data.record.audio.truePeakDb).toBeLessThanOrEqual(-0.9);
    expect(data.record.models.length).toBeGreaterThan(2);
    expect(data.check.verdict).toBeDefined();

    const web = (body: unknown) => fetch(`${base()}/api/mix`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    expect((await (await web({ name: "tale-mix", ...data.record.mix })).json()).version).toBe("v002");
    const part = await (await web({ name: "tale-part", ...settings, sounds: [...settings.sounds, { from: "knock@v001", paragraph: 1 }], paragraphs: { from: 2, to: 2 } })).json();
    expect(part).toMatchObject({ prompt: "Then somebody knocked.", mix: { paragraphs: { from: 2, to: 2 } } });
    expect(part.seconds).toBeCloseTo(speech.speech.parts[1].seconds + 5, 1);
    const refused = async (extra: Record<string, unknown>) => (await web({ name: "tale-bad", ...settings, ...extra })).text();
    expect(await refused({ sounds: [{ from: "knock@v001", paragraph: 3 }] })).toMatch(/no paragraph 3/);
    expect(await refused({ paragraphs: { from: 2, to: 3 } })).toMatch(/no paragraph 3/);
    expect(await refused({ paragraphs: { from: 2, to: 1 } })).toMatch(/before from/);
    expect(await refused({ speech: "knock@v001" })).toMatch(/speech is needed/);
    expect(await refused({ music: undefined, sounds: [] })).toMatch(/music, sounds or both/);
    expect(await refused({ name: "tale" })).toMatch(/already used by a speech/);
    await c.close();
  });
});

describe("story shows", () => {
  it("writes short subtitle lines that cover the whole text and time", () => {
    const text = "Dr. Grim & the <old> car waited by the gate, under the ice, until somebody came down the hill with a lamp in one hand. \"Bring me home.\" It did.";
    const vtt = captions([{ text, paragraph: 1, start: 3, seconds: 10 }, { text: "Then nothing.", paragraph: 2, start: 14, seconds: 1.5 }]);
    const cues = vtt.trim().split("\n\n").slice(1).map((c) => c.split("\n"));
    expect(cues[0]![0]).toMatch(/^00:00:03\.000 --> /);
    expect(cues.at(-1)![0]).toBe("00:00:14.000 --> 00:00:15.500");
    expect(cues.every((c) => c[1]!.length <= 90)).toBe(true);
    expect(cues.slice(0, -1).map((c) => c[1]).join(" ")).toBe(text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;"));
  });

  it("makes a video with pictures at the paragraphs, beside a busy card, and refuses what doesn't fit", async () => {
    const c = await connect(true);
    const make = async (tool: string, args: Record<string, unknown>) => expect((await waitJob(c, (await call(c, tool, args)).data.jobId, 30000)).state).toBe("done");
    await make("generate_speech", { name: "tale", text: "The fire was low.\n\nThen somebody knocked.", voice: "an old man" });
    await make("generate_sound", { name: "fire", prompt: "a crackling fire", seconds: 2, loop: true });
    await make("generate_image", image("gate", { count: 3 }));
    await call(c, "audio_mix", { name: "tale-mix", speech: "tale@v001", sounds: [{ from: "fire@v001", throughout: true }], leadIn: 2, leadOut: 2 });
    const mix = (await call(c, "asset_get", { name: "tale-mix", version: "v001" })).data.record;
    const second = (await call(c, "asset_get", { name: "tale", version: "v001" })).data.record.speech.parts[1].start + 2;

    comfy.delayMs = 60_000;
    const busy = (await call(c, "generate_image", image("slow"))).data.jobId;
    const settings = { audio: "tale-mix@v001", pictures: [{ from: "gate@v002", paragraph: 2, move: "left" }, { from: "gate@v001" }], fade: 0.5 };
    const id = (await call(c, "show_create", { name: "tale-show", ...settings })).data.jobId;
    const job = await waitJob(c, id, 60000);
    expect(job).toMatchObject({ state: "done", versions: [{ name: "tale-show", version: "v001" }] });
    expect((await call(c, "job_get", { jobId: busy })).data.state).toBe("running");

    const { record } = (await call(c, "asset_get", { name: "tale-show", version: "v001" })).data;
    expect(record).toMatchObject({ type: "show", status: "new", seconds: mix.seconds, size: { width: 1920, height: 1080 }, scenes: [{ picture: "gate@v001", start: 0, move: "in" }, { picture: "gate@v002", paragraph: 2, move: "left" }] });
    expect(record.scenes[1].start).toBeCloseTo(second, 1);
    const film = await fetch(`${base()}/files/tale-show/v001/final.mp4`, { headers: auth });
    expect(film.headers.get("content-type")).toBe("video/mp4");
    const file = path.join(tmp, "film.mp4");
    await fs.writeFile(file, Buffer.from(await film.arrayBuffer()));
    const { stderr } = await ffmpeg(["-i", file, "-map", "0:v", "-f", "null", "-"]);
    expect(stderr).toMatch(/h264.*1920x1080/);
    expect(stderr).toMatch(/Audio: aac/);
    expect(stderr).toMatch(/Subtitle: mov_text/);
    expect(Number(/frame=\s*(\d+)(?![\s\S]*frame=)/.exec(stderr)![1])).toBe(Math.round(mix.seconds * 25));

    await call(c, "audio_mix", { name: "tale-part", speech: "tale@v001", paragraphs: { from: 2, to: 2 }, sounds: [{ from: "fire@v001", throughout: true }], leadIn: 1, leadOut: 1 });
    const part = await waitJob(c, (await call(c, "show_create", { name: "part-show", ...settings, audio: "tale-part@v001", pictures: [{ from: "gate@v001", paragraph: 1 }, { from: "gate@v002", paragraph: 2 }] })).data.jobId, 60000);
    expect(part.state).toBe("done");
    expect((await call(c, "asset_get", { name: "part-show", version: "v001" })).data.record).toMatchObject({ prompt: "Then somebody knocked.", scenes: [{ picture: "gate@v002", start: 0 }] });
    expect(await (await fetch(`${base()}/files/part-show/v001/captions.vtt`, { headers: auth })).text()).toMatch(/^WEBVTT\n\n00:00:01\.000 --> [^\n]+\nThen somebody knocked\.\n$/);

    const web = (extra: Record<string, unknown>) => fetch(`${base()}/api/jobs/show`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ name: "tale-bad", ...settings, ...extra }) });
    const refused = async (extra: Record<string, unknown>) => (await web(extra)).text();
    expect(await refused({ pictures: [{ from: "gate@v001", paragraph: 3 }] })).toMatch(/no paragraph 3/);
    expect(await refused({ pictures: [{ from: "gate@v001" }, { from: "gate@v002", offset: 0.4 }] })).toMatch(/less than a second apart/);
    expect(await refused({ pictures: [{ from: "gate@v001" }, { from: "gate@v002", offset: 500 }] })).toMatch(/the sound ends at/);
    expect(await refused({ audio: "fire@v001" })).toMatch(/mix or speech is needed/);
    expect(await refused({ pictures: [{ from: "tale@v001" }] })).toMatch(/image or map is needed/);

    const interrupts = comfy.interrupts;
    const stopped = await (await web({ name: "tale-show", ...record.show, shape: "tall" })).json();
    await fetch(`${base()}/api/jobs/${stopped.id}/cancel`, { method: "POST", headers: auth });
    expect((await waitJob(c, stopped.id)).state).toBe("cancelled");
    expect(comfy.interrupts).toBe(interrupts);
    expect((await call(c, "job_get", { jobId: busy })).data.state).toBe("running");
    await call(c, "job_cancel", { jobId: busy });
    await c.close();
  }, 90_000);
});

describe("speech", () => {
  const long = `${"The forge has not gone cold in three hundred years. ".repeat(8)}\n\nThen the last ember died.`;

  it("splits a text at sentence ends, with a longer pause between paragraphs, and loses no words", () => {
    const parts = pieces(long);
    expect(parts.length).toBe(3);
    expect(parts.every((p) => p.text.length <= 300 && /[.]$/.test(p.text))).toBe(true);
    expect(parts.map((p) => p.pause)).toEqual([0.35, 0.8, 0.8]);
    const words = (s: string) => s.split(/\s+/).filter(Boolean);
    expect(words(parts.map((p) => p.text).join(" "))).toEqual(words(long));
    const endless = "ember ".repeat(200) + "x".repeat(700);
    expect(pieces(endless).every((p) => p.text.length <= 300)).toBe(true);
    expect(pieces(endless).map((p) => p.text).join("").replace(/ /g, "")).toBe(endless.replace(/ /g, ""));
  });

  it("makes a voice from a description, copies it for the rest of the text, and keeps it for later jobs", async () => {
    const c = await connect(true);
    expect((await call(c, "service_status")).data.available).toContain("speech");
    await waitJob(c, (await call(c, "generate_image", image("before"))).data.jobId);
    const frees = comfy.frees;
    const id = (await call(c, "generate_speech", { name: "narrator", text: long, voice: "an old hoarse storyteller", seed: 5 })).data.jobId;
    const job = await waitJob(c, id, 30000);
    expect(job).toMatchObject({ state: "done", versions: [{ name: "narrator", version: "v001" }] });
    expect(comfy.frees).toBeGreaterThan(frees);
    expect(tts.requests.map((r) => r.path)).toEqual(["design", "speak", "speak"]);
    expect(tts.requests[1]).toMatchObject({ sampleText: tts.requests[0]!.text, seed: 5 });

    const a = await call(c, "asset_get", { name: "narrator", version: "v001" });
    expect(a.data.record).toMatchObject({
      type: "speech", prompt: long, speech: { voice: "an old hoarse storyteller", sampleText: tts.requests[0]!.text }, audio: { channels: 1, sampleRate: 48000 },
    });
    expect(a.data.record.audio.lufs).toBeCloseTo(-16, 0);
    expect(a.data.record.models.map((m: any) => m.licence)).toEqual(["Apache-2.0", "Apache-2.0"]);
    expect(a.data.check).toMatchObject({ verdict: "ok" });
    expect(a.content.some((x) => x.type === "image")).toBe(true);

    const sample = tts.requests[1]!.sample;
    tts.requests = [];
    // 299 characters: a length whose time limit is not a whole number of minutes.
    const text = `${"The roads woke".padEnd(298, " again")}.`;
    const next = await waitJob(c, (await call(c, "generate_speech", { name: "chapter-two", text, sameVoiceAs: "narrator@v001" })).data.jobId, 30000);
    expect(next.state).toBe("done");
    expect(tts.requests).toMatchObject([{ path: "speak", text, sample }]);
    const second = (await call(c, "asset_get", { name: "chapter-two", version: "v001" })).data.record;
    expect(second.speech).toMatchObject({ voice: "an old hoarse storyteller", sameVoiceAs: "narrator@v001" });

    const unloads = tts.unloads;
    await waitJob(c, (await call(c, "generate_image", image("after"))).data.jobId);
    expect(tts.unloads).toBeGreaterThan(unloads);
    const usage = (await fs.readFile(path.join(tmp, "data/usage.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l)).filter((l) => l.model === "Qwen3-TTS 1.7B");
    expect(usage.map((u) => u.cold)).toEqual([true, true, false, false]);
    await c.close();
  });

  it("tries another seed when the model misses the end, and gives up plainly after three", async () => {
    const c = await connect();
    tts.ranOn = 1;
    const ask = (name: string) => call(c, "generate_speech", { name, text: "Hold the line.", voice: "a gruff mechanic", seed: 7 });
    expect((await waitJob(c, (await ask("orders")).data.jobId, 30000)).state).toBe("done");
    expect(tts.requests.map((r) => r.seed)).toEqual([7, 1007]);
    tts.ranOn = 3;
    const failed = await waitJob(c, (await ask("orders-two")).data.jobId, 30000);
    expect(failed).toMatchObject({ state: "failed", error: expect.stringMatching(/did not stop/) });
    await c.close();
  });

  it("needs one voice that exists, and says what to run when the server or its models are missing", async () => {
    const c = await connect();
    const say = (extra: Record<string, unknown>) => call(c, "generate_speech", { name: "line", text: "Hold the line.", ...extra });
    expect((await say({})).isError).toBe(true);
    expect((await say({ voice: "a man", sameVoiceAs: "line@v001" })).isError).toBe(true);
    expect((await say({ sameVoiceAs: "nobody@v001" })).data).toMatch(/No asset named/);
    await waitJob(c, (await call(c, "generate_image", image("beetle"))).data.jobId);
    expect((await say({ sameVoiceAs: "beetle@v001" })).data).toMatch(/is not speech/);
    await fs.rm(path.join(tmp, "models/tts"), { recursive: true });
    expect((await say({ voice: "a man" })).data).toMatch(/make models-voice/);
    expect((await call(c, "service_status")).data.available).not.toContain("speech");
    await c.close();
    await svc!.close();
    for (const m of MODELS.filter((x) => x.startsWith("tts/"))) {
      await fs.mkdir(path.dirname(path.join(tmp, "models", m)), { recursive: true });
      await fs.writeFile(path.join(tmp, "models", m), m);
    }
    svc = await startService(env({ TTS_URL: "http://127.0.0.1:9" }));
    const off = await fetch(`${base()}/api/jobs/speech`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ name: "line", text: "Hold the line.", voice: "a man" }) });
    expect(await off.text()).toMatch(/make tts-up/);
  });
});

const worldMap = (extra: Record<string, unknown> = {}) => ({
  name: "world-map", kind: "world", prompt: "aged parchment map of a dark fantasy realm", width: 768, height: 512,
  areas: [
    { id: "clockwork-caves", shape: "ellipse", x: 0.22, y: 0.25, rx: 0.13, ry: 0.12, description: "rocky hills with a glowing cave mouth" },
    { id: "mire", shape: "polygon", points: [[0.6, 0.6], [0.9, 0.6], [0.8, 0.9]], description: "black swamp" },
  ],
  places: [{ id: "forge", x: 0.48, y: 0.52, description: "small stone workshop with a chimney" }],
  paths: [{ id: "forge-to-caves", points: [[0.48, 0.52], [0.36, 0.41], [0.24, 0.30]], description: "dirt road" }],
  ...extra,
});

describe("maps", () => {
  it("make art, guide, overlay and layout, with the guide sent as a reference", async () => {
    const c = await connect(true);
    const id = (await call(c, "generate_map", worldMap({ seed: 3 }))).data.jobId;
    expect((await waitJob(c, id)).state).toBe("done");
    const a = await call(c, "asset_get", { name: "world-map", version: "v001" });
    const r = a.data.record;
    expect(r.type).toBe("map");
    expect(r.files).toEqual(expect.arrayContaining(["original.png", "final.webp", "guide.png", "overlay.png", "layout.json", "workflow.json",
      "layout-pass.png", "workflow-places.json", "record.json"]));
    expect(r.prompt).toContain("The red area at the top left becomes rocky hills with a glowing cave mouth.");
    expect(r.prompt).toContain("The blue area at the bottom right becomes black swamp.");
    expect(r.prompt).not.toContain("workshop");
    expect(r.places).toHaveLength(1);
    expect(r.places[0].prompt).toContain("small stone workshop with a chimney, seen from above");
    expect(r.prompt).toContain("No text");
    expect(r.prompt).not.toContain("rune");
    expect(r.references[0].id).toBe("guide.png");
    expect(comfy.prompts).toHaveLength(2); // the layout pass, then one pass for the single place
    const [layoutPass, placePass] = comfy.prompts as any[];
    expect(layoutPass.ref1_load.inputs.image).toMatch(/^forge-guide-/);
    expect(layoutPass.guider.inputs.positive).toEqual(["ref1_positive", 0]);
    expect(placePass.masked.class_type).toBe("SetLatentNoiseMask");
    expect(placePass.masked.inputs.mask).toEqual(["load", 1]);
    expect(placePass.load.inputs.image).toMatch(/-0-0\.png$/);

    const get = async (f: string) => Buffer.from(await (await fetch(`${base()}/files/world-map/v001/${f}`, { headers: auth })).arrayBuffer());
    const guide = await sharp(await get("guide.png")).raw().toBuffer({ resolveWithObject: true });
    expect([guide.info.width, guide.info.height]).toEqual([768, 512]);
    const at = (x: number, y: number) => { const i = (Math.round(y * 512) * 768 + Math.round(x * 768)) * guide.info.channels; return [...guide.data.subarray(i, i + 3)]; };
    expect(at(0.42, 0.465)).toEqual([0x3b, 0x2a, 0x1a]); // on the path; places are not drawn in the guide
    expect(at(0.22, 0.18)).toEqual([0xd3, 0x3a, 0x2c]); // inside the red ellipse
    expect(at(0.95, 0.05)).toEqual([0xe8, 0xdc, 0xc0]); // plain background
    expect((await sharp(await get("overlay.png")).metadata()).width).toBe(768);
    const layout = JSON.parse((await get("layout.json")).toString());
    expect(layout.places[0]).toMatchObject({ id: "forge", x: 0.48, y: 0.52 });
    expect(a.content.some((x) => x.type === "image")).toBe(true);
    await c.close();
  });

  it("resume after a restart at the place that was being painted", async () => {
    comfy.delayMs = 400;
    const places = [
      { id: "forge", x: 0.48, y: 0.52, description: "small stone workshop" },
      { id: "camp", x: 0.3, y: 0.7, description: "campfire" },
      { id: "tower", x: 0.7, y: 0.3, description: "watch tower" },
    ];
    let c = await connect();
    const id = (await call(c, "generate_map", worldMap({ seed: 3, places }))).data.jobId;
    for (let i = 0; i < 300 && !(await call(c, "job_get", { jobId: id })).data.progress.step.includes("painting camp"); i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    await c.close();
    await svc!.close();
    svc = await startService(env());
    c = await connect();
    expect((await waitJob(c, id)).state).toBe("done");
    const runs = (suffix: string) => comfy.prompts.filter((p) => JSON.stringify(p).includes(`"forge/${id}/${suffix}"`)).length;
    expect([runs("0"), runs("0-0"), runs("0-1"), runs("0-2")]).toEqual([1, 1, 2, 1]);
    const r = (await call(c, "asset_get", { name: "world-map", version: "v001" })).data.record;
    expect(r.places.map((p: { id: string }) => p.id)).toEqual(["forge", "camp", "tower"]);
    expect(await fs.readdir(path.join(tmp, "data/work"))).toEqual([]);
    await c.close();
  });

  it("repaint only a circle inside the 5% ring when painting a place", async () => {
    const { placeInput, pastePlace } = await import("../map.js");
    const l = { width: 768, height: 512, areas: [], paths: [], places: [{ id: "p", x: 0.5, y: 0.5, description: "x" }] };
    const art = await sharp({ create: { width: 768, height: 512, channels: 3, background: { r: 10, g: 20, b: 30 } } }).png().toBuffer();
    const input = await sharp(await placeInput(art, l, l.places[0]!)).raw().toBuffer({ resolveWithObject: true });
    const alpha = (x: number, y: number) => input.data[(y * input.info.width + x) * 4 + 3];
    expect(alpha(384, 384)).toBe(0); // the place's own spot is to be repainted
    expect(alpha(5, 5)).toBe(255); // the rest is context
    const white = await sharp({ create: { width: 768, height: 768, channels: 3, background: { r: 255, g: 255, b: 255 } } }).png().toBuffer();
    const out = await sharp(await pastePlace(art, white, l, l.places[0]!)).removeAlpha().raw().toBuffer();
    const px = (x: number, y: number) => out[(y * 768 + x) * 3];
    expect(px(384, 256)).toBeGreaterThan(240); // painted at the place
    expect(px(384 + Math.round(768 * 0.05), 256)).toBe(10); // nothing changes at the edge of the 5% ring
    expect(px(10, 10)).toBe(10);
  });

  it("refuse layouts with repeated ids, positions outside 0-1, or nothing in them", async () => {
    const c = await connect();
    const bad = [
      worldMap({ places: [{ id: "clockwork-caves", x: 0.5, y: 0.5, description: "a tower" }] }),
      worldMap({ places: [{ id: "forge", x: 1.2, y: 0.5, description: "a tower" }] }),
      worldMap({ areas: [], places: [], paths: [] }),
      worldMap({ places: [{ id: "../etc", x: 0.5, y: 0.5, description: "a tower" }] }),
    ];
    for (const args of bad) expect((await call(c, "generate_map", args)).isError).toBe(true);
    expect(comfy.prompts.length).toBe(0);
    await c.close();
  });
});

describe("firewall in the admin panel", () => {
  it("saves who may reach each port for the root helper, and asks before closing SSH", async () => {
    await svc!.close();
    const key = "b".repeat(44);
    svc = await startService(env({ ADMIN_TOKEN: key, MCP_RECEIVERS: "192.168.0.247" }));
    const fw = async (body?: unknown, headers: Record<string, string> = { "X-Forge-Admin": key }) => {
      const r = await fetch(`${base()}/api/admin/firewall`, { method: body ? "POST" : "GET", headers: { ...auth, "Content-Type": "application/json", ...headers }, body: body && JSON.stringify(body) });
      return { status: r.status, data: await r.json() as any };
    };
    expect((await fw(undefined, {})).status).toBe(403);
    expect((await fw()).data).toMatchObject({ saved: false, enabled: false, helper: { installed: false }, listed: ["192.168.0.247"] });

    const modes = { forge: "listed", cam: "listed", ssh: "none", vision: "none" };
    const asked = await fw({ enabled: true, modes });
    expect([asked.status, asked.data.error]).toEqual([400, expect.stringContaining("Confirm")]);
    // The home network can't be worked out from a loopback FORGE_HOST.
    expect((await fw({ enabled: true, modes: { ...modes, ssh: "network" } })).status).toBe(400);

    const saved = await fw({ enabled: true, modes, confirmNoSsh: true });
    expect(saved.status).toBe(200);
    expect(saved.data.rules).toEqual({ forge: ["192.168.0.247"], cam: ["192.168.0.247"], ssh: [], vision: [] });
    const file = JSON.parse(await fs.readFile(path.join(tmp, "data", "firewall.json"), "utf8"));
    expect(file).toMatchObject({ enabled: true, rules: saved.data.rules });
    const actions = (await (await fetch(`${base()}/api/actions?hours=1&search=firewall`, { headers: auth })).json() as any).actions;
    expect(actions[0]).toMatchObject({ action: "change firewall", target: "on" });
  });

  it("tells a refused computer where to let it in", () => {
    expect(refusedMessage("192.168.0.99")).toMatch(/192\.168\.0\.99.*Admin tab.*Let in a computer.*Firewall section/);
  });
});
