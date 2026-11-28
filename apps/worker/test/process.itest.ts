/*
 * Process-level tests: the built worker and API run as real child processes against the
 * test Postgres and Redis, with scripts/mock-llm.mjs (test tooling) standing in for the provider.
 * TCP proxies let a dependency be "down" at startup and then come up.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDocument, type PrismaClient } from "@lomi/db";
import { createTestDb, type TestDb } from "@lomi/db/testing";
import { fixturesDir, sleep } from "@lomi/shared";
import { flushRedis, testRedisUrl, waitFor } from "./harness.js";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "../../..");
const MOCK_PORT = 4011;
const API_PORT = 4012;
const PG_PROXY_PORT = 15432;
const REDIS_PROXY_PORT = 16379;

let db: TestDb;
let prisma: PrismaClient;
const children: ChildProcess[] = [];
const proxies: { close: () => void }[] = [];

beforeAll(async () => {
  db = await createTestDb("proc");
  prisma = db.prisma;
});
beforeEach(async () => {
  await db.reset();
  await flushRedis();
});
afterEach(async () => {
  for (const c of children.splice(0)) c.kill("SIGKILL");
  for (const p of proxies.splice(0)) p.close();
  await sleep(100);
});
afterAll(async () => {
  await db.close();
});

// ---- helpers --------------------------------------------------------------------------

interface Proc {
  proc: ChildProcess;
  logs: string[];
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  alive: () => boolean;
}

function spawnNode(script: string, env: Record<string, string>): Proc {
  const proc = spawn(process.execPath, [join(ROOT, script)], {
    cwd: ROOT,
    env: { PATH: process.env["PATH"] ?? "", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(proc);
  const logs: string[] = [];
  const collect = (chunk: Buffer): void => {
    for (const line of chunk.toString("utf8").split("\n")) if (line.trim()) logs.push(line);
  };
  proc.stdout?.on("data", collect);
  proc.stderr?.on("data", collect);
  let done = false;
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    proc.on("exit", (code, signal) => {
      done = true;
      resolve({ code, signal });
    });
  });
  return { proc, logs, exited, alive: () => !done };
}

const hasLog = (p: Proc, needle: string): boolean => p.logs.some((l) => l.includes(needle));

function baseEnv(over: Record<string, string> = {}): Record<string, string> {
  return {
    DATABASE_URL: db.url,
    REDIS_URL: testRedisUrl(),
    LLM_BASE_URL: `http://127.0.0.1:${MOCK_PORT}/v1`,
    LLM_API_KEY: "test-key",
    LLM_MODEL: "mock-model",
    LLM_TIMEOUT_MS: "20000",
    RECONCILE_SECONDS: "1",
    LOG_LEVEL: "info",
    ...over,
  };
}

async function startMock(delayMs = 0): Promise<void> {
  const m = spawnNode("scripts/mock-llm.mjs", { MOCK_LLM_PORT: String(MOCK_PORT), MOCK_LLM_DELAY_MS: String(delayMs) });
  await waitFor(async () => (await fetch(`http://127.0.0.1:${MOCK_PORT}/healthz`).then((r) => r.ok).catch(() => false)) || null, 10000, 100);
  void m;
}
const control = (body: object) =>
  fetch(`http://127.0.0.1:${MOCK_PORT}/__control`, { method: "POST", body: JSON.stringify(body) });
const mockStats = async (): Promise<{ inFlight: number; requests: number; ok: number }> =>
  (await fetch(`http://127.0.0.1:${MOCK_PORT}/__stats`)).json() as Promise<{ inFlight: number; requests: number; ok: number }>;

/** A TCP forwarder that can be started and stopped to simulate a dependency going away and returning. */
function startProxy(listenPort: number, targetPort: number): { close: () => void } {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((client) => {
    const upstream = net.connect(targetPort, "127.0.0.1");
    sockets.add(client);
    sockets.add(upstream);
    client.pipe(upstream);
    upstream.pipe(client);
    const drop = (): void => {
      client.destroy();
      upstream.destroy();
      sockets.delete(client);
      sockets.delete(upstream);
    };
    client.on("error", drop).on("close", drop);
    upstream.on("error", drop).on("close", drop);
  });
  server.listen(listenPort, "127.0.0.1");
  const handle = {
    close: () => {
      for (const s of sockets) s.destroy();
      server.close();
    },
  };
  proxies.push(handle);
  return handle;
}

const pgPort = (): number => Number(new URL(db.url).port || "5432");
const redisPort = (): number => Number(new URL(testRedisUrl()).port || "6379");
const viaProxy = (url: string, port: number): string => {
  const u = new URL(url);
  u.hostname = "127.0.0.1";
  u.port = String(port);
  return u.toString();
};

async function newFixtureRun(file = "invoice-001.pdf") {
  const pdf = new Uint8Array(readFileSync(join(fixturesDir(), "documents", file)));
  const c = await createDocument(prisma, { type: "invoice", title: "proc", filename: file, pdf });
  if (!c) throw new Error("not created");
  return c;
}
const runRow = (runId: string) => prisma.extractionRun.findUniqueOrThrow({ where: { id: runId } });
const waitStatus = (runId: string, want: string, ms = 30000) =>
  waitFor(async () => ((await runRow(runId)).status === want ? true : null), ms, 150);

// ---- SIGTERM ----------------------------------------------------------------------------

describe("worker SIGTERM", () => {
  it("exits cleanly mid-extraction and leaves the run recoverable by the next worker", async () => {
    await startMock(15000); // each call takes 15s, so SIGTERM arrives mid-call
    const { runId, versionId } = await newFixtureRun();
    const a = spawnNode("apps/worker/dist/main.js", baseEnv());

    await waitStatus(runId, "extracting");
    await waitFor(async () => ((await mockStats()).inFlight >= 1 ? true : null), 10000, 100);

    a.proc.kill("SIGTERM");
    const exit = await Promise.race([a.exited, sleep(20000).then(() => "timeout" as const)]);
    expect(exit).not.toBe("timeout");
    expect(exit).toMatchObject({ code: 0 });
    expect(hasLog(a, "shutting down")).toBe(true);

    // Not lost, not failed: the run is still extracting under the dead worker's lease.
    const after = await runRow(runId);
    expect(after.status).toBe("extracting");
    expect(after.attempt).toBe(1);
    expect(await prisma.extractedValue.count({ where: { versionId } })).toBe(0);

    // A new worker's boot sweep recovers it.
    await control({ delayMs: 0 });
    const b = spawnNode("apps/worker/dist/main.js", baseEnv());
    await waitStatus(runId, "extracted");
    expect((await runRow(runId)).attempt).toBe(2);
    expect(await prisma.extractedValue.count({ where: { versionId } })).toBe(5);
    expect(hasLog(b, "boot sweep expired foreign leases")).toBe(true);
  }, 90000);

  it("exits promptly with code 0 when idle", async () => {
    await startMock();
    const w = spawnNode("apps/worker/dist/main.js", baseEnv());
    await waitFor(async () => (hasLog(w, "worker started") ? true : null), 15000, 100);
    const started = Date.now();
    w.proc.kill("SIGTERM");
    const exit = await w.exited;
    expect(exit.code).toBe(0);
    expect(Date.now() - started).toBeLessThan(6000);
  }, 40000);
});

// ---- dependencies unavailable at startup ------------------------------------------------------

describe("startup with a dependency unavailable", () => {
  it("worker: Postgres down at start, retries without crashing, then connects and works", async () => {
    await startMock();
    const w = spawnNode("apps/worker/dist/main.js", baseEnv({ DATABASE_URL: viaProxy(db.url, PG_PROXY_PORT) }));
    await sleep(4000);
    expect(w.alive()).toBe(true);
    expect(hasLog(w, "waiting for postgres")).toBe(true);
    expect(hasLog(w, "worker started")).toBe(false);

    startProxy(PG_PROXY_PORT, pgPort()); // Postgres "comes up"
    await waitFor(async () => (hasLog(w, "worker started") ? true : null), 20000, 200);
    expect(w.alive()).toBe(true);

    const { runId } = await newFixtureRun();
    await waitStatus(runId, "extracted");
  }, 60000);

  it("worker: Redis down at start, does not crash, and recovers the queued run when Redis returns", async () => {
    await startMock();
    const { runId } = await newFixtureRun();
    const w = spawnNode("apps/worker/dist/main.js", baseEnv({ REDIS_URL: viaProxy(testRedisUrl(), REDIS_PROXY_PORT) }));
    await sleep(4000);
    expect(w.alive()).toBe(true);
    expect((await runRow(runId)).status).toBe("queued"); // nothing could be enqueued yet

    startProxy(REDIS_PROXY_PORT, redisPort()); // Redis "comes back"
    await waitStatus(runId, "extracted", 40000);
    expect(w.alive()).toBe(true);
  }, 80000);

  it("api: Postgres down at start, retries without crashing, then serves", async () => {
    const api = spawnNode("apps/api/dist/main.js", baseEnv({ DATABASE_URL: viaProxy(db.url, PG_PROXY_PORT), PORT: String(API_PORT) }));
    await sleep(3500);
    expect(api.alive()).toBe(true);
    expect(hasLog(api, "waiting for postgres")).toBe(true);
    await expect(fetch(`http://127.0.0.1:${API_PORT}/healthz`)).rejects.toThrow();

    startProxy(PG_PROXY_PORT, pgPort());
    const health = await waitFor(
      async () => (await fetch(`http://127.0.0.1:${API_PORT}/healthz`).then((r) => r.json() as Promise<{ status: string }>).catch(() => null)),
      20000,
      200,
    );
    expect(health.status).toBe("ok");
    expect(api.alive()).toBe(true);
  }, 50000);

  it("api: Redis down at start, still accepts uploads (202) and keeps the run queued for the reconciler", async () => {
    const api = spawnNode("apps/api/dist/main.js", baseEnv({ REDIS_URL: viaProxy(testRedisUrl(), REDIS_PROXY_PORT), PORT: String(API_PORT) }));
    await waitFor(async () => (hasLog(api, "api listening") ? true : null), 20000, 100);

    const form = new FormData();
    form.set("type", "invoice");
    form.set("file", new Blob([readFileSync(join(fixturesDir(), "documents", "invoice-001.pdf"))], { type: "application/pdf" }), "invoice-001.pdf");
    const started = Date.now();
    const res = await fetch(`http://127.0.0.1:${API_PORT}/documents`, { method: "POST", body: form });
    expect(res.status).toBe(202);
    expect(Date.now() - started).toBeLessThan(4000);
    const body = (await res.json()) as { versionId: string };
    expect((await prisma.extractionRun.findUniqueOrThrow({ where: { versionId: body.versionId } })).status).toBe("queued");
    expect(api.alive()).toBe(true);
  }, 50000);
});
