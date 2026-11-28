import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";

const base = { DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x" };

describe("loadConfig", () => {
  it("applies defaults and allows an empty API key", () => {
    const c = loadConfig(base);
    expect(c.llmApiKey).toBe("");
    expect(c.leaseSeconds).toBe(60);
    expect(c.maxAttempts).toBe(3);
  });
  it("rejects an LLM timeout that exceeds the lease", () => {
    expect(() => loadConfig({ ...base, LLM_TIMEOUT_MS: "90000" })).toThrow(/shorter than LEASE_SECONDS/);
  });
  it("rejects missing connection urls", () => {
    expect(() => loadConfig({})).toThrow(/Invalid configuration/);
  });
});
