import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/**
 * Parses KEY=VALUE lines the way Docker Compose reads an unquoted .env value: the value is
 * everything after the first "=" up to the end of the line (a "#" or spaces after the "=" are
 * NOT a comment). Matching surrounding quotes are dropped. Blank lines and lines starting
 * with "#" are skipped.
 */
export function parseEnvLikeCompose(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1);
    const quoted = /^(["'])(.*)\1$/.exec(value);
    if (quoted) value = quoted[2] ?? "";
    out[key] = value;
  }
  return out;
}

describe("parseEnvLikeCompose (the parser the tests below rely on)", () => {
  it("takes everything after the = as the value, so a trailing comment becomes part of it", () => {
    const v = parseEnvLikeCompose("LLM_API_KEY=            # empty by default\n");
    expect(v["LLM_API_KEY"]).toBe("            # empty by default"); // the bug this guards against
  });
  it("skips comment and blank lines and drops matching quotes", () => {
    const v = parseEnvLikeCompose('# comment\n\nA=1\nB="two words"\nC=\n');
    expect(v).toEqual({ A: "1", B: "two words", C: "" });
  });
});

describe(".env.example", () => {
  const values = parseEnvLikeCompose(readFileSync(resolve(root, ".env.example"), "utf8"));

  it("defines the variables the stack reads", () => {
    for (const k of ["DATABASE_URL", "REDIS_URL", "LLM_BASE_URL", "LLM_MODEL", "LLM_API_KEY", "LLM_TIMEOUT_MS", "LEASE_SECONDS", "HEARTBEAT_SECONDS", "RECONCILE_SECONDS", "MAX_ATTEMPTS", "LOG_LEVEL"]) {
      expect(values, k).toHaveProperty(k);
    }
  });

  it("has no value containing whitespace or '#' (no inline comments, no prose placeholders)", () => {
    for (const [k, v] of Object.entries(values)) {
      expect(v, `${k} contains whitespace`).not.toMatch(/\s/);
      expect(v, `${k} contains '#'`).not.toContain("#");
    }
  });

  it("ships LLM_API_KEY completely empty", () => {
    expect(values["LLM_API_KEY"]).toBe("");
  });

  it("ships a usable model id and base URL", () => {
    expect(values["LLM_MODEL"]).toMatch(/^[A-Za-z0-9._/-]+$/);
    expect(values["LLM_BASE_URL"]).toMatch(/^https:\/\/\S+$/);
  });
});

describe("the env block in AGENTS.md", () => {
  const md = readFileSync(resolve(root, "AGENTS.md"), "utf8");
  const section = md.slice(md.indexOf("## 3. Environment variables"));
  const block = /```\n([\s\S]*?)```/.exec(section)?.[1] ?? "";
  const values = parseEnvLikeCompose(block);

  it("has the same rule: no inline comments or whitespace in values, empty key", () => {
    expect(Object.keys(values).length).toBeGreaterThan(5);
    for (const [k, v] of Object.entries(values)) {
      expect(v, `${k} contains whitespace`).not.toMatch(/\s/);
      expect(v, `${k} contains '#'`).not.toContain("#");
    }
    expect(values["LLM_API_KEY"]).toBe("");
  });
});
