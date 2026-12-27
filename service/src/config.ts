import { isIP } from "node:net";
import path from "node:path";
import { z } from "zod";

export interface Config {
  token: string;
  /** Second secret for the admin panel; the panel is off without it. */
  adminToken?: string;
  host: string;
  port: number;
  receivers: string[];
  /** Addresses allowed the web page, its API and file downloads, but not /mcp. */
  webReceivers: string[];
  comfyUrl: string;
  /** The llama.cpp router with the text models. */
  llmUrl: string;
  /** The Qwen3-TTS server. */
  ttsUrl: string;
  databaseUrl: string;
  queuePollMs: number;
  dataDir: string;
  workflowsDir: string;
  configDir: string;
  modelsDir: string;
  jobTimeoutMs: number;
  /** How long a service that borrowed the card may stay silent before it loses it. */
  leaseSilenceMs: number;
  publicUrl: string;
}

/** True for loopback and private (home network) IPv4/IPv6 addresses. */
export function isPrivateAddress(ip: string): boolean {
  const v = ip.replace(/^::ffff:/, "");
  if (isIP(v) === 4) {
    const [a, b] = v.split(".").map(Number) as [number, number];
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 169 && b === 254);
  }
  if (isIP(v) === 6) {
    const l = v.toLowerCase();
    return l === "::1" || l.startsWith("fc") || l.startsWith("fd") || l.startsWith("fe80:");
  }
  return false;
}

const ipList = z.string().transform((s, ctx) => {
  const ips = s.split(",").map((x) => x.trim()).filter(Boolean);
  for (const ip of ips) {
    if (!isIP(ip)) ctx.addIssue({ code: "custom", message: `not an IP address: ${ip}` });
    else if (!isPrivateAddress(ip)) ctx.addIssue({ code: "custom", message: `not a home-network address: ${ip}` });
  }
  return ips;
});

const EnvSchema = z.object({
  FORGE_TOKEN: z.string({ error: "FORGE_TOKEN is missing. Run `make token` on the asset computer." })
    .regex(/^[A-Za-z0-9_-]{43,}$/, "FORGE_TOKEN must be at least 32 random bytes (43+ URL-safe characters). Run `make token`."),
  ADMIN_TOKEN: z.string().regex(/^[A-Za-z0-9_-]{43,}$/, "ADMIN_TOKEN must be at least 32 random bytes (43+ URL-safe characters). Run `make token`.").optional(),
  FORGE_HOST: z.string({ error: "FORGE_HOST is missing: set it to this computer's home-network address." })
    .refine((h) => isIP(h) !== 0 && isPrivateAddress(h), "FORGE_HOST must be a loopback or home-network IP, never a public one."),
  FORGE_PORT: z.coerce.number().int().min(0).max(65535).default(8765),
  MCP_RECEIVERS: ipList.default([]),
  WEB_RECEIVERS: ipList.default([]),
  COMFY_URL: z.url().default("http://127.0.0.1:8188"),
  LLM_URL: z.url().default("http://127.0.0.1:8090"),
  TTS_URL: z.url().default("http://127.0.0.1:8092"),
  FORGE_DATABASE_URL: z.string({ error: "FORGE_DATABASE_URL is missing: the job queue needs its Postgres database." })
    .regex(/^postgres(ql)?:\/\/[^:]+:[^@]+@/, "FORGE_DATABASE_URL must be postgresql://user:password@host:port/database. Run `make token` for the password."),
  FORGE_QUEUE_POLL_MS: z.coerce.number().int().min(50).max(10_000).default(500),
  FORGE_LEASE_SILENCE_MS: z.coerce.number().int().min(100).default(60_000),
  FORGE_DATA: z.string().default("/data"),
  FORGE_WORKFLOWS: z.string().default("/app/workflows"),
  FORGE_CONFIG: z.string().default("/app/config"),
  COMFY_MODELS: z.string().default("/models"),
  JOB_TIMEOUT_MINUTES: z.coerce.number().positive().max(240).default(15),
});

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const r = EnvSchema.safeParse(env);
  if (!r.success) {
    const lines = r.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`);
    throw new Error(`Forge Assets cannot start:\n${lines.join("\n")}`);
  }
  const e = r.data;
  return {
    token: e.FORGE_TOKEN,
    adminToken: e.ADMIN_TOKEN,
    host: e.FORGE_HOST,
    port: e.FORGE_PORT,
    receivers: e.MCP_RECEIVERS,
    webReceivers: e.WEB_RECEIVERS,
    comfyUrl: e.COMFY_URL.replace(/\/$/, ""),
    llmUrl: e.LLM_URL.replace(/\/$/, ""),
    ttsUrl: e.TTS_URL.replace(/\/$/, ""),
    databaseUrl: e.FORGE_DATABASE_URL,
    queuePollMs: e.FORGE_QUEUE_POLL_MS,
    dataDir: path.resolve(e.FORGE_DATA),
    workflowsDir: path.resolve(e.FORGE_WORKFLOWS),
    configDir: path.resolve(e.FORGE_CONFIG),
    modelsDir: path.resolve(e.COMFY_MODELS),
    jobTimeoutMs: e.JOB_TIMEOUT_MINUTES * 60_000,
    leaseSilenceMs: e.FORGE_LEASE_SILENCE_MS,
    publicUrl: `http://${e.FORGE_HOST.includes(":") ? `[${e.FORGE_HOST}]` : e.FORGE_HOST}:${e.FORGE_PORT}`,
  };
}
