import { createServer, type Server } from "node:http";
import sharp from "sharp";

/** A stand-in for ComfyUI's HTTP API, so tests run without the graphics card. */
export class FakeComfy {
  server?: Server;
  port = 0;
  delayMs = 150;
  oomTimes = 0;
  /** When set, audio jobs return this many seconds instead of what the graph asked for. */
  audioSeconds?: number;
  /** When set, 3D jobs return a file without triangles. */
  emptyMesh = false;
  /** Pictures for the next sprite cutouts, in order, instead of the drawn figure. */
  cutouts: Buffer[] = [];
  active = 0;
  maxActive = 0;
  prompts: Record<string, unknown>[] = [];
  frees = 0;
  interrupts = 0;
  private history: Record<string, any> = {};
  private running = new Map<string, unknown[]>();
  private images = new Map<string, Buffer>();
  private n = 0;

  /** What a ComfyUI restart loses: its history and the models on the card. */
  restart(): void {
    this.history = {};
  }

  get url() { return `http://127.0.0.1:${this.port}`; }

  async start(port = 0): Promise<void> {
    this.server = createServer(async (req, res) => {
      const url = new URL(req.url!, "http://x");
      const body = async () => { const c = []; for await (const x of req) c.push(x as Buffer); return Buffer.concat(c); };
      const json = (v: unknown, status = 200) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(v)); };
      if (url.pathname === "/system_stats") return json({ system: { comfyui_version: "fake", pytorch_version: "fake" }, devices: [{ name: "Fake GPU", vram_total: 12 * 2 ** 30, vram_free: 10 * 2 ** 30 }] });
      if (url.pathname === "/prompt" && req.method === "POST") {
        const { prompt, client_id } = JSON.parse((await body()).toString());
        const id = `p${++this.n}`;
        this.prompts.push(prompt);
        const entry = [this.n, id, prompt, { client_id, create_time: Date.now() }];
        this.running.set(id, entry);
        void this.execute(id, prompt).then(() => {
          this.running.delete(id);
          this.history[id].prompt = entry;
          this.history[id].status.messages.push(["execution_success", { timestamp: Date.now() }]);
        });
        return json({ prompt_id: id, number: this.n });
      }
      if (url.pathname === "/queue") return json({ queue_running: [...this.running.values()], queue_pending: [] });
      if (url.pathname === "/history" && req.method === "GET") return json(Object.fromEntries(Object.entries(this.history).filter(([, e]) => e.prompt)));
      if (url.pathname.startsWith("/history/")) {
        const id = url.pathname.slice(9);
        return json(this.history[id] ? { [id]: this.history[id] } : {});
      }
      if (url.pathname === "/history" && req.method === "POST") {
        for (const id of JSON.parse((await body()).toString()).delete ?? []) delete this.history[id];
        return json({});
      }
      if (url.pathname === "/view") {
        const img = this.images.get(url.searchParams.get("filename")!);
        if (!img) return json({ error: "nope" }, 404);
        res.writeHead(200, { "Content-Type": "application/octet-stream" });
        return res.end(img);
      }
      if (url.pathname === "/upload/image") {
        const raw = (await body()).toString("latin1");
        const name = /filename="([^"]+)"/.exec(raw)?.[1] ?? "upload.png";
        return json({ name, subfolder: "", type: "input" });
      }
      if (url.pathname === "/free") { await body(); this.frees++; return json({}); }
      if (url.pathname === "/interrupt") { await body(); this.interrupts++; return json({}); }
      json({ error: "not found" }, 404);
    });
    await new Promise<void>((r) => this.server!.listen(port, "127.0.0.1", r));
    this.port = (this.server!.address() as { port: number }).port;
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    this.server.closeAllConnections();
    await new Promise((r) => this.server!.close(r));
    this.server = undefined;
  }

  private async execute(id: string, prompt: Record<string, any>): Promise<void> {
    this.active++;
    this.maxActive = Math.max(this.maxActive, this.active);
    await new Promise((r) => setTimeout(r, this.delayMs));
    this.active--;
    if (this.oomTimes > 0) {
      this.oomTimes--;
      this.history[id] = { status: { status_str: "error", completed: false, messages: [["execution_error", { node_type: "KSampler", exception_type: "torch.OutOfMemoryError", exception_message: "CUDA out of memory" }]] }, outputs: {} };
      return;
    }
    const audioSave = Object.values(prompt).find((n: any) => n.class_type === "SaveAudio") as any;
    if (audioSave) {
      const latent = Object.values(prompt).find((n: any) => /^Empty.*LatentAudio$/.test(n.class_type)) as any;
      const filename = `${String(audioSave.inputs.filename_prefix).replace(/\//g, "_")}_00001_.flac`;
      this.images.set(filename, toneWav(this.audioSeconds ?? Number(latent.inputs.seconds)));
      this.history[id] = { status: { status_str: "success", completed: true, messages: [] }, outputs: { save: { audio: [{ filename, subfolder: "", type: "output" }] } } };
      return;
    }
    const glbSave = Object.values(prompt).find((n: any) => n.class_type === "SaveGLB") as any;
    if (glbSave) {
      const file = (node: any, ext: string) => `${String(node.inputs.filename_prefix).replace(/\//g, "_")}_00001_.${ext}`;
      const glb = file(glbSave, "glb"), views = file(Object.values(prompt).find((n: any) => n.class_type === "SaveImage"), "png");
      this.images.set(glb, glbFile(this.emptyMesh ? [] : [[0, 0, 0, 1, 0, 0, 0, 1, 0], [1, 0, 0, 1, 1, 0, 0, 1, 0]]));
      const images = [];
      for (let i = 0; i < 4; i++) {
        const filename = views.replace("00001", `0000${i + 1}`);
        this.images.set(filename, await sharp({ create: { width: 768, height: 768, channels: 3, background: { r: 60 * i, g: 90, b: 90 } } }).png().toBuffer());
        images.push({ filename, subfolder: "", type: "output" });
      }
      this.history[id] = { status: { status_str: "success", completed: true, messages: [] }, outputs: { save: { "3d": [{ filename: glb, subfolder: "", type: "output" }] }, views: { images } } };
      return;
    }
    const video = Object.values(prompt).find((n: any) => n.class_type === "WanFirstLastFrameToVideo") as any;
    const saves = Object.values(prompt).filter((n: any) => n.class_type === "SaveImage") as any[];
    const drawn = Object.values(prompt).some((n: any) => n.class_type === "EmptyFlux2LatentImage");
    if (video || (saves.length > 1 && !drawn)) {
      const outputs: Record<string, unknown> = {};
      for (const [k, s] of saves.entries()) {
        const clear = prompt[s.inputs.images[0]].class_type === "JoinImageWithAlpha";
        const images = [];
        for (let i = 0; i < (video?.inputs.length ?? 1); i++) {
          const filename = `${String(s.inputs.filename_prefix).replace(/\//g, "_")}_${String(i + 1).padStart(5, "0")}_.png`;
          this.images.set(filename, (!video && clear && this.cutouts.shift()) || await figure(video ? i : 0, clear));
          images.push({ filename, subfolder: "", type: "output" });
        }
        outputs[`save${k}`] = { images };
      }
      this.history[id] = { status: { status_str: "success", completed: true, messages: [] }, outputs };
      return;
    }
    const seed = (Object.values(prompt).find((n: any) => n.class_type === "RandomNoise") as any)?.inputs.noise_seed ?? 0;
    const images = [];
    for (const save of saves) {
      const filename = `${String(save.inputs.filename_prefix).replace(/\//g, "_")}_00001_.png`;
      const img = prompt[save.inputs.images?.[0]]?.class_type === "JoinImageWithAlpha"
        ? await sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
            .composite([{ input: { create: { width: 20, height: 30, channels: 4, background: { r: 200, g: 150, b: 50, alpha: 1 } } }, left: 22, top: 17 }]).png().toBuffer()
        : await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: seed % 256, g: (seed >> 8) % 256, b: 77 } } }).png().toBuffer();
      this.images.set(filename, img);
      images.push({ filename, subfolder: "", type: "output" });
    }
    this.history[id] = { status: { status_str: "success", completed: true, messages: [] }, outputs: { save: { images } } };
  }
}

/** A GLB with one mesh; every triangle is nine numbers. */
export function glbFile(triangles: number[][]): Buffer {
  const points = Buffer.alloc(triangles.length * 36);
  triangles.flat().forEach((v, i) => points.writeFloatLE(v, i * 4));
  const doc = JSON.stringify({ asset: { version: "2.0" }, bufferViews: [{ buffer: 0, byteLength: points.length }],
    accessors: [{ bufferView: 0, componentType: 5126, type: "VEC3", count: triangles.length * 3 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }] });
  const json = Buffer.from(doc.padEnd(Math.ceil(doc.length / 4) * 4));
  const head = Buffer.alloc(20), binary = Buffer.alloc(8);
  head.write("glTF", 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(28 + json.length + points.length, 8); head.writeUInt32LE(json.length, 12); head.write("JSON", 16);
  binary.writeUInt32LE(points.length, 0); binary.write("BIN\0", 4, "latin1");
  return Buffer.concat([head, json, binary, points]);
}

/** Stereo 44.1 kHz WAV: 0.1 s silence, a 220 Hz tone with a little noise, 0.2 s silence. */
export function toneWav(seconds: number, rate = 44_100): Buffer {
  const n = Math.round(seconds * rate);
  const pcm = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const on = t > 0.1 && t < seconds - 0.2;
    const v = on ? 0.5 * Math.sin(2 * Math.PI * 220 * t) + 0.05 * (Math.random() * 2 - 1) : 0;
    const s16 = Math.round(v * 32767);
    pcm.writeInt16LE(s16, i * 4);
    pcm.writeInt16LE(s16, i * 4 + 2);
  }
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVE", 8);
  h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 4, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

/** A figure that stands still, then swings an arm once every 20 frames, then stands still again. */
function figure(frame: number, clear: boolean): Promise<Buffer> {
  const moving = frame >= 4 && frame <= 45;
  const swing = moving ? Math.round(24 * Math.sin((2 * Math.PI * (frame - 4)) / 20)) : 0;
  const part = (width: number, height: number, left: number, top: number, r: number) =>
    ({ input: { create: { width, height, channels: 4 as const, background: { r, g: 90, b: 40, alpha: 1 } } }, left, top });
  return sharp({ create: { width: 160, height: 160, channels: 4, background: { r: 180, g: 180, b: 180, alpha: clear ? 0 : 1 } } })
    .composite([part(30, 100, 65, 40, 200), part(40, 14, 60 + swing, 70, 40)]).png().toBuffer();
}
