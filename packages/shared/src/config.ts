import { z } from "zod";

const num = (def: number) => z.coerce.number().int().positive().default(def);

const schema = z
  .object({
    DATABASE_URL: z.string().min(1),
    REDIS_URL: z.string().min(1),
    LLM_BASE_URL: z.string().default("https://generativelanguage.googleapis.com/v1beta/openai/"),
    LLM_MODEL: z.string().default(""),
    LLM_API_KEY: z.string().default(""),
    LLM_TIMEOUT_MS: num(45000),
    LEASE_SECONDS: num(60),
    HEARTBEAT_SECONDS: num(15),
    RECONCILE_SECONDS: num(15),
    MAX_ATTEMPTS: num(5),
    LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
    PORT: num(3000),
  })
  .refine((e) => e.LLM_TIMEOUT_MS < e.LEASE_SECONDS * 1000, {
    message: "LLM_TIMEOUT_MS must be shorter than LEASE_SECONDS",
  })
  .refine((e) => e.HEARTBEAT_SECONDS < e.LEASE_SECONDS, {
    message: "HEARTBEAT_SECONDS must be shorter than LEASE_SECONDS",
  });

export interface AppConfig {
  databaseUrl: string;
  redisUrl: string;
  llmBaseUrl: string;
  llmModel: string;
  llmApiKey: string;
  llmTimeoutMs: number;
  leaseSeconds: number;
  heartbeatSeconds: number;
  reconcileSeconds: number;
  maxAttempts: number;
  logLevel: "debug" | "info" | "warn" | "error";
  port: number;
}

/** Parses and validates environment variables. Throws a readable error when invalid. */
export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const detail = parsed.error.issues.map((i) => `${i.path.join(".") || "env"}: ${i.message}`).join("; ");
    throw new Error(`Invalid configuration: ${detail}`);
  }
  const e = parsed.data;
  return {
    databaseUrl: e.DATABASE_URL,
    redisUrl: e.REDIS_URL,
    llmBaseUrl: e.LLM_BASE_URL,
    llmModel: e.LLM_MODEL,
    llmApiKey: e.LLM_API_KEY,
    llmTimeoutMs: e.LLM_TIMEOUT_MS,
    leaseSeconds: e.LEASE_SECONDS,
    heartbeatSeconds: e.HEARTBEAT_SECONDS,
    reconcileSeconds: e.RECONCILE_SECONDS,
    maxAttempts: e.MAX_ATTEMPTS,
    logLevel: e.LOG_LEVEL,
    port: e.PORT,
  };
}
