import { createServer, type Server } from "node:http";
import { toneWav } from "./fake-comfy.js";

/** A stand-in for the speech server in docker/tts: a tone about as long as the text. */
export class FakeTts {
  server?: Server;
  port = 0;
  loaded: "design" | "speak" | null = null;
  unloads = 0;
  /** How many of the next requests miss the end of the text. */
  ranOn = 0;
  requests: { path: string; text: string; voice?: string; sample?: string; sampleText?: string; seed: number }[] = [];

  get url() { return `http://127.0.0.1:${this.port}`; }

  async start(): Promise<void> {
    this.server = createServer(async (req, res) => {
      const json = (v: unknown, status = 200) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(v)); };
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      if (req.url === "/health") return json({ ok: true, loaded: this.loaded });
      if (req.url === "/unload") { this.loaded = null; this.unloads++; return json({ ok: true }); }
      const path = req.url!.slice(1);
      if (path !== "design" && path !== "speak") return json({ error: "Not found." }, 404);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      this.requests.push({ path, ...body });
      this.loaded = path;
      if (this.ranOn > 0) { this.ranOn--; return json({ error: "The model did not stop at the end of the text." }, 422); }
      res.writeHead(200, { "Content-Type": "audio/wav" });
      res.end(toneWav(1 + body.text.length / 100));
    });
    await new Promise<void>((r) => this.server!.listen(0, "127.0.0.1", r));
    this.port = (this.server!.address() as { port: number }).port;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise((r) => this.server!.close(r));
  }
}
