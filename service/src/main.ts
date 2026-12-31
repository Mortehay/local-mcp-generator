import path from "node:path";
import { fileURLToPath } from "node:url";
import { Access } from "./access.js";
import { Firewall } from "./firewall.js";
import { ActionLog } from "./actions.js";
import { Checker } from "./check.js";
import { CheckRules } from "./check-rules.js";
import { Comfy } from "./comfy.js";
import { Concepts, presetFile } from "./concepts.js";
import { loadConfig } from "./config.js";
import { Engine } from "./engine.js";
import { Forge } from "./forge.js";
import { Givers } from "./givers.js";
import { createHttpServer } from "./http.js";
import { musicRunner, soundRunner } from "./audio-jobs.js";
import { imageRunner } from "./image.js";
import { Imaginer, loreRunner } from "./imagine.js";
import { Llm } from "./llm.js";
import { leaseRunner, Leases } from "./lease.js";
import { Lore } from "./lore.js";
import { mapRunner } from "./map.js";
import { modelRunner } from "./model.js";
import { conceptPreviewRunner } from "./concept-preview.js";
import { JobQueue } from "./jobs.js";
import { Library } from "./library.js";
import { log } from "./log.js";
import { showRunner } from "./show.js";
import { speechRunner } from "./speech.js";
import { spriteRunner } from "./sprite-jobs.js";
import { Sprites } from "./sprites.js";
import { References } from "./references.js";
import { Tokens } from "./tokens.js";

export async function startService(env: NodeJS.ProcessEnv = process.env) {
  const config = loadConfig(env);
  const comfy = new Comfy(config.comfyUrl);
  const concepts = new Concepts(config.databaseUrl, presetFile(config.configDir));
  await concepts.start();
  const engine = new Engine(comfy, config, concepts, path.resolve(env.COMFY_OUTPUT ?? "/comfy-output"));
  await engine.resume();
  const library = new Library(config.dataDir);
  const rules = new CheckRules(path.join(config.dataDir, "check-rules.json"));
  await rules.start();
  if (rules.error) log("check.rules", { error: rules.error });
  const checker = new Checker(library, rules);
  await checker.start();
  const refs = new References(config.dataDir, library);
  const imaginer = new Imaginer(new Llm(config.llmUrl, engine.usage), new Lore(config.dataDir), concepts);
  const sprites = new Sprites(config.dataDir);
  const leases = new Leases(config.leaseSilenceMs);
  const givers = new Givers(path.join(config.dataDir, "givers.json"));
  await givers.start();
  const queue: JobQueue = new JobQueue({
    dir: path.join(config.dataDir, "jobs"),
    workDir: path.join(config.dataDir, "work"),
    databaseUrl: config.databaseUrl,
    runners: {
      image: imageRunner(engine, library, refs, imaginer), map: mapRunner(engine, library, imaginer),
      sound: soundRunner(engine, library, imaginer), music: musicRunner(engine, library, imaginer), lore: loreRunner(imaginer),
      speech: speechRunner(engine, library), show: showRunner(library),
      model: modelRunner(engine, library, refs, imaginer),
      vision: leaseRunner(engine, leases), concept: conceptPreviewRunner(engine),
      sprite: spriteRunner(engine, sprites, imaginer.llm, () => queue.waiting()[0]?.type === "sprite"),
    },
    timeoutMs: config.jobTimeoutMs,
    onInterrupt: () => comfy.interrupt(),
    onVersion: async (type, label) => { if (Checker.covers(type)) await checker.after(label); },
    pollMs: config.queuePollMs,
    giverOf: (job) => givers.of(job).id,
    held: (job) => Boolean(givers.holding(job)),
  });
  await queue.start();
  const actions = new ActionLog(path.join(config.dataDir, "actions.jsonl"), comfy);
  actions.start();
  const forge = new Forge(engine, queue, library, refs, imaginer, actions, sprites, leases, checker, givers);
  const uiDir = env.FORGE_UI ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "ui");
  const access = new Access(config);
  await access.start();
  const firewall = new Firewall({ dataDir: config.dataDir, host: config.host, port: config.port }, access);
  await firewall.start();
  const tokens = new Tokens(config.token, config.dataDir);
  await tokens.start();
  const server = createHttpServer(config, forge, uiDir, access, tokens, firewall);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, resolve);
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : config.port;
  log("listening", { url: `http://${config.host}:${port}`, receivers: config.receivers, webReceivers: config.webReceivers, comfy: config.comfyUrl });
  return {
    port, forge,
    async close() {
      // Open connections (a web page polling, an MCP stream) would otherwise hold close() until Docker kills the process.
      const closed = new Promise((r) => server.close(r));
      server.closeAllConnections();
      await closed;
      await queue.stop();
      await concepts.stop();
      await checker.stop();
      access.stop();
      await tokens.stop();
      await actions.stop();
      log("stopped", {});
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  startService().then((svc) => {
    const stop = () => { log("stopping"); void svc.close().then(() => process.exit(0)); };
    process.on("SIGTERM", stop);
    process.on("SIGINT", stop);
  }, (e) => {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(1);
  });
}
