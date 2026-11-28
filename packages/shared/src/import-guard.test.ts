import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcDir = dirname(fileURLToPath(import.meta.url));
const FORBIDDEN = ["bullmq", "ioredis"];

/** Collects every import specifier reachable from a source file through relative imports. */
function collect(file: string, seen = new Map<string, string[]>()): Map<string, string[]> {
  if (seen.has(file)) return seen;
  const source = readFileSync(file, "utf8");
  const specs = [...source.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1] ?? "");
  seen.set(file, specs);
  for (const spec of specs) {
    if (spec.startsWith(".")) collect(resolve(dirname(file), spec.replace(/\.js$/, ".ts")), seen);
  }
  return seen;
}

describe("shared root entry", () => {
  const graph = collect(resolve(srcDir, "index.ts"));

  it("never reaches bullmq or ioredis through its import graph", () => {
    for (const [file, specs] of graph) {
      for (const spec of specs) {
        expect(FORBIDDEN.some((f) => spec === f || spec.startsWith(`${f}/`)), `${file} imports ${spec}`).toBe(false);
      }
    }
  });

  it("does not include the queue module", () => {
    expect([...graph.keys()].some((f) => f.endsWith("queue.ts"))).toBe(false);
  });

  it("has a guard that would actually catch a queue import (self-check)", () => {
    const queueGraph = collect(resolve(srcDir, "queue.ts"));
    const all = [...queueGraph.values()].flat();
    expect(all).toContain("bullmq");
  });
});
