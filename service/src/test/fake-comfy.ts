import { createServer, type Server } from "node:http";
import sharp from "sharp";

/** A stand-in for ComfyUI's HTTP API, so tests run without the graphics card. */
export class FakeComfy {
  server?: Server;
  port = 0;
  delayMs = 150;
  oomTimes = 0;
  active = 0;
  maxActive = 0;
  prompts: Record<string, unknown>[] = [];
  frees = 0;
  interrupts = 0;
  private history: Record<string, unknown> = {};
  private images = new Map<string, Buffer>();
  private n = 0;

  get url() { return `http://127.0.0.1:${this.port}`; }

  async start(port = 0): Promise<void> {
    this.server = createServer(async (req, res) => {
      const url = new URL(req.url!, "http://x");
      const body = async () => { const c = []; for await (const x of req) c.push(x as Buffer); return Buffer.concat(c); };
      const json = (v: unknown, status = 200) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(v)); };
      if (url.pathname === "/system_stats") return json({ system: { comfyui_version: "fake", pytorch_version: "fake" }, devices: [{ name: "Fake GPU", vram_total: 12 * 2 ** 30, vram_free: 10 * 2 ** 30 }] });
      if (url.pathname === "/prompt" && req.method === "POST") {
        const { prompt } = JSON.parse((await body()).toString());
        const id = `p${++this.n}`;
        this.prompts.push(prompt);
        void this.execute(id, prompt);
        return json({ prompt_id: id, number: this.n });
      }
      if (url.pathname.startsWith("/history/")) {
        const id = url.pathname.slice(9);
        return json(this.history[id] ? { [id]: this.history[id] } : {});
      }
      if (url.pathname === "/history" && req.method === "POST") { await body(); return json({}); }
      if (url.pathname === "/view") {
        const img = this.images.get(url.searchParams.get("filename")!);
        if (!img) return json({ error: "nope" }, 404);
        res.writeHead(200, { "Content-Type": "image/png" });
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
    const save = Object.values(prompt).find((n: any) => n.class_type === "SaveImage") as any;
    const isCutout = Object.values(prompt).some((n: any) => n.class_type === "RemoveBackground");
    const seed = (Object.values(prompt).find((n: any) => n.class_type === "RandomNoise") as any)?.inputs.noise_seed ?? 0;
    const filename = `${String(save.inputs.filename_prefix).replace(/\//g, "_")}_00001_.png`;
    const img = isCutout
      ? await sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
          .composite([{ input: { create: { width: 20, height: 30, channels: 4, background: { r: 200, g: 150, b: 50, alpha: 1 } } }, left: 22, top: 17 }]).png().toBuffer()
      : await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: seed % 256, g: (seed >> 8) % 256, b: 77 } } }).png().toBuffer();
    this.images.set(filename, img);
    this.history[id] = { status: { status_str: "success", completed: true, messages: [] }, outputs: { save: { images: [{ filename, subfolder: "", type: "output" }] } } };
  }
}
