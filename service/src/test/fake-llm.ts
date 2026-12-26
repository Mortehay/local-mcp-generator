import { createServer, type Server } from "node:http";

/** A stand-in for the llama.cpp router: answers chat requests with a numbered text that echoes the idea. */
export class FakeLlm {
  server?: Server;
  port = 0;
  delayMs = 20;
  requests: { model: string; messages: { role: string; content: string }[] }[] = [];
  loaded?: string;
  private n = 0;

  get url() { return `http://127.0.0.1:${this.port}`; }

  async start(): Promise<void> {
    this.server = createServer(async (req, res) => {
      const json = (v: unknown, status = 200) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(v)); };
      const url = new URL(req.url!, "http://x");
      if (url.pathname === "/models") {
        return json({ data: ["writer", "lore"].map((id) => ({ id, status: { value: id === this.loaded ? "loaded" : "unloaded" } })) });
      }
      if (url.pathname === "/v1/chat/completions" && req.method === "POST") {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const body = JSON.parse(Buffer.concat(chunks).toString());
        this.requests.push({ model: body.model, messages: body.messages });
        this.loaded = body.model;
        await new Promise((r) => setTimeout(r, this.delayMs));
        const idea = /Idea: (.*)/.exec(body.messages.at(-1).content)?.[1] ?? "lore";
        const content = body.response_format
          ? JSON.stringify(Object.fromEntries(body.response_format.json_schema.schema.required.map((k: string) => [k, `drafted ${k}`])))
          : body.model === "lore"
          ? `The ${idea} is old and full of brass. It was written as text number ${++this.n}.`
          : `"Prompt: ${idea}, imagined detail number ${++this.n}, under a cold forge light."`;
        return json({ choices: [{ message: { role: "assistant", content } }], usage: { prompt_tokens: 100, completion_tokens: 40 } });
      }
      json({ error: "not found" }, 404);
    });
    await new Promise<void>((r) => this.server!.listen(0, "127.0.0.1", r));
    this.port = (this.server!.address() as { port: number }).port;
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    this.server.closeAllConnections();
    await new Promise((r) => this.server!.close(r));
    this.server = undefined;
  }
}
