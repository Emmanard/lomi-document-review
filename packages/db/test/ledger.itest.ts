import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createLogger, fixturesDir, sleep } from "@lomi/shared";
import {
  claimRun,
  createDocument,
  createVersion,
  expireForeignLeases,
  expireLeases,
  failOrRetryRun,
  heartbeat,
  persistExtraction,
  reviewValue,
  seedFixtures,
  ExtractionInProgressError,
  VersionNotCurrentError,
  type PrismaClient,
  type ValueRow,
} from "../src/index.js";
import { createTestDb, type TestDb } from "../src/testing.js";

let db: TestDb;
let prisma: PrismaClient;
const pdf = (): Uint8Array<ArrayBuffer> => new Uint8Array(Buffer.from("%PDF-1.4 test"));

beforeAll(async () => {
  db = await createTestDb("db");
  prisma = db.prisma;
});
beforeEach(async () => {
  await db.reset();
});
afterAll(async () => {
  await db.close();
});

const newDoc = async (id?: string) => {
  const created = await createDocument(prisma, { id, type: "invoice", title: "t", filename: "a.pdf", pdf: pdf() });
  if (!created) throw new Error("not created");
  return created;
};
const runRow = async (runId: string) =>
  prisma.extractionRun.findUniqueOrThrow({ where: { id: runId } });
const values = (n = 2): ValueRow[] =>
  Array.from({ length: n }, (_, i) => ({
    field: `f${i}`, fieldType: "string", rawValue: "v", value: "v", evidence: "f: v",
    evidenceStart: null, evidenceEnd: null, gapReason: null,
  }));
const expireNow = (runId: string) =>
  prisma.$executeRaw`UPDATE extraction_runs SET lease_expires_at = now() - interval '1 second' WHERE id = ${runId}::uuid`;

describe("claim", () => {
  it("lets exactly one of many concurrent claimers win", async () => {
    const { runId } = await newDoc();
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => claimRun(prisma, runId, `w${i}`, 60)),
    );
    const winners = results.filter((r) => r !== null);
    expect(winners).toHaveLength(1);
    expect(winners[0]?.attempt).toBe(1);
    const run = await runRow(runId);
    expect(run.status).toBe("extracting");
    expect(run.attempt).toBe(1);
    expect(run.leaseExpiresAt).not.toBeNull();
  });

  it("does not claim a run that is not yet available", async () => {
    const { runId } = await newDoc();
    await prisma.$executeRaw`UPDATE extraction_runs SET available_at = now() + interval '1 hour' WHERE id = ${runId}::uuid`;
    expect(await claimRun(prisma, runId, "w", 60)).toBeNull();
  });

  it("does not claim a run that is already extracting", async () => {
    const { runId } = await newDoc();
    await claimRun(prisma, runId, "w1", 60);
    expect(await claimRun(prisma, runId, "w2", 60)).toBeNull();
  });
});

describe("heartbeat", () => {
  it("extends the lease for the owner and refuses a stale attempt or other worker", async () => {
    const { runId } = await newDoc();
    await claimRun(prisma, runId, "w1", 5);
    expect(await heartbeat(prisma, runId, 1, "w1", 60)).toBe(true);
    expect(await heartbeat(prisma, runId, 2, "w1", 60)).toBe(false);
    expect(await heartbeat(prisma, runId, 1, "w2", 60)).toBe(false);
  });
});

describe("fencing", () => {
  it("rejects a stale worker's commit after a newer attempt claimed the run", async () => {
    const { runId, versionId } = await newDoc();
    const a = await claimRun(prisma, runId, "A", 60);
    expect(a?.attempt).toBe(1);

    await expireNow(runId);
    expect(await expireLeases(prisma)).toEqual({ requeued: 1, failed: 0 });
    const b = await claimRun(prisma, runId, "B", 60);
    expect(b?.attempt).toBe(2);

    const stale = await persistExtraction(prisma, { runId, attempt: 1, workerId: "A", versionId, parsedText: "stale", values: values(3) });
    expect(stale).toBe(false);
    expect(await prisma.extractedValue.count({ where: { versionId } })).toBe(0);
    expect((await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } })).parsedText).toBeNull();

    const fresh = await persistExtraction(prisma, { runId, attempt: 2, workerId: "B", versionId, parsedText: "fresh", values: values(2) });
    expect(fresh).toBe(true);
    expect(await prisma.extractedValue.count({ where: { versionId } })).toBe(2);
    expect((await runRow(runId)).status).toBe("extracted");
  });

  it("accepts a commit whose lease has expired if nobody else claimed the run", async () => {
    const { runId, versionId } = await newDoc();
    await claimRun(prisma, runId, "A", 60);
    await expireNow(runId);
    const ok = await persistExtraction(prisma, { runId, attempt: 1, workerId: "A", versionId, parsedText: "t", values: values(1) });
    expect(ok).toBe(true);
  });

  it("creates no duplicate values when the same version is extracted twice", async () => {
    const { runId, versionId } = await newDoc();
    await claimRun(prisma, runId, "A", 60);
    await persistExtraction(prisma, { runId, attempt: 1, workerId: "A", versionId, parsedText: "t", values: values(3) });
    const before = await prisma.extractedValue.findMany({ where: { versionId }, orderBy: { field: "asc" } });

    // Second execution, e.g. a manual retry or crash recovery path.
    await prisma.$executeRaw`UPDATE extraction_runs SET status = 'queued', available_at = now() WHERE id = ${runId}::uuid`;
    const second = await claimRun(prisma, runId, "A", 60);
    expect(second?.attempt).toBe(2);
    expect(await persistExtraction(prisma, { runId, attempt: 2, workerId: "A", versionId, parsedText: "t", values: values(3) })).toBe(true);

    const after = await prisma.extractedValue.findMany({ where: { versionId }, orderBy: { field: "asc" } });
    expect(after).toHaveLength(3);
    expect(after.map((v) => v.id)).toEqual(before.map((v) => v.id));
  });
});

describe("failure handling", () => {
  it("defaults to five attempts: requeues four times, then fails", async () => {
    const { runId } = await newDoc();
    expect((await runRow(runId)).attemptLimit).toBe(5);
    for (let attempt = 1; attempt <= 5; attempt++) {
      await prisma.$executeRaw`UPDATE extraction_runs SET available_at = now() WHERE id = ${runId}::uuid`;
      const claim = await claimRun(prisma, runId, "w", 60);
      expect(claim?.attempt).toBe(attempt);
      const out = await failOrRetryRun(prisma, { runId, attempt, workerId: "w", error: "boom", permanent: false, backoffSeconds: 5 });
      expect(out).toBe(attempt < 5 ? "queued" : "failed");
    }
    const run = await runRow(runId);
    expect(run.status).toBe("failed");
    expect(run.lastError).toBe("boom");
    expect(run.completedAt).not.toBeNull();
  });

  it("applies the backoff to available_at", async () => {
    const { runId } = await newDoc();
    await claimRun(prisma, runId, "w", 60);
    await failOrRetryRun(prisma, { runId, attempt: 1, workerId: "w", error: "x", permanent: false, backoffSeconds: 30 });
    const run = await runRow(runId);
    expect(run.status).toBe("queued");
    expect(run.availableAt.getTime()).toBeGreaterThan(Date.now() + 20_000);
  });

  it("fails immediately on a permanent error", async () => {
    const { runId } = await newDoc();
    await claimRun(prisma, runId, "w", 60);
    expect(await failOrRetryRun(prisma, { runId, attempt: 1, workerId: "w", error: "no key", permanent: true, backoffSeconds: 5 })).toBe("failed");
  });

  it("ignores a failure report from a worker that no longer owns the run", async () => {
    const { runId } = await newDoc();
    await claimRun(prisma, runId, "w1", 60);
    expect(await failOrRetryRun(prisma, { runId, attempt: 1, workerId: "w2", error: "x", permanent: true, backoffSeconds: 5 })).toBeNull();
    expect((await runRow(runId)).status).toBe("extracting");
  });
});

describe("lease expiry", () => {
  it("requeues expired runs and fails them when attempts are exhausted", async () => {
    const a = await newDoc();
    const b = await newDoc();
    await claimRun(prisma, a.runId, "w", 60);
    await claimRun(prisma, b.runId, "w", 60);
    await prisma.$executeRaw`UPDATE extraction_runs SET attempt_limit = 1 WHERE id = ${b.runId}::uuid`;
    await expireNow(a.runId);
    await expireNow(b.runId);
    expect(await expireLeases(prisma)).toEqual({ requeued: 1, failed: 1 });
    const ra = await runRow(a.runId);
    expect(ra.status).toBe("queued");
    expect(ra.lastError).toBe("lease expired");
    expect((await runRow(b.runId)).status).toBe("failed");
  });

  it("leaves a live lease alone", async () => {
    const { runId } = await newDoc();
    await claimRun(prisma, runId, "w", 60);
    expect(await expireLeases(prisma)).toEqual({ requeued: 0, failed: 0 });
  });

  it("boot sweep expires leases of other worker identities only", async () => {
    const mine = await newDoc();
    const theirs = await newDoc();
    await claimRun(prisma, mine.runId, "self", 60);
    await claimRun(prisma, theirs.runId, "old-process", 60);
    expect(await expireForeignLeases(prisma, "self")).toBe(1);
    expect(await expireLeases(prisma)).toEqual({ requeued: 1, failed: 0 });
    expect((await runRow(mine.runId)).status).toBe("extracting");
    expect((await runRow(theirs.runId)).status).toBe("queued");
  });
});

describe("versions", () => {
  it("serializes concurrent uploads: one new version, one in-progress rejection", async () => {
    const { documentId, runId } = await newDoc();
    await claimRun(prisma, runId, "w", 60);
    const doc = await prisma.document.findUniqueOrThrow({ where: { id: documentId } });
    await persistExtraction(prisma, { runId, attempt: 1, workerId: "w", versionId: doc.currentVersionId ?? "", parsedText: "t", values: values(1) });

    const results = await Promise.allSettled([
      createVersion(prisma, documentId, "b.pdf", pdf()),
      createVersion(prisma, documentId, "c.pdf", pdf()),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toBeInstanceOf(ExtractionInProgressError);
    expect(await prisma.documentVersion.count({ where: { documentId } })).toBe(2);
  });

  it("allows a new version when the current one failed, and numbers it correctly", async () => {
    const { documentId, runId } = await newDoc();
    await claimRun(prisma, runId, "w", 60);
    await failOrRetryRun(prisma, { runId, attempt: 1, workerId: "w", error: "x", permanent: true, backoffSeconds: 5 });
    const v2 = await createVersion(prisma, documentId, "b.pdf", pdf());
    expect(v2.versionNumber).toBe(2);
  });
});

describe("schema constraints", () => {
  it("rejects a value that has neither a value nor a gap reason", async () => {
    const { versionId } = await newDoc();
    await expect(
      prisma.extractedValue.create({ data: { versionId, field: "x", fieldType: "string" } }),
    ).rejects.toThrow();
  });
  it("rejects a second value for the same version and field", async () => {
    const { versionId } = await newDoc();
    await prisma.extractedValue.create({ data: { versionId, field: "x", fieldType: "string", gapReason: "r" } });
    await expect(
      prisma.extractedValue.create({ data: { versionId, field: "x", fieldType: "string", gapReason: "r" } }),
    ).rejects.toThrow();
  });
});

describe("seed", () => {
  it("is idempotent and seeds version 1 of each fixture with a queued run", async () => {
    const logger = createLogger("error");
    const first = await seedFixtures(prisma, fixturesDir(), logger);
    expect(first.inserted).toHaveLength(3);
    const second = await seedFixtures(prisma, fixturesDir(), logger);
    expect(second.inserted).toHaveLength(0);
    expect(second.skipped).toHaveLength(3);

    expect(await prisma.document.count()).toBe(3);
    expect(await prisma.documentVersion.count()).toBe(3);
    const runs = await prisma.extractionRun.findMany();
    expect(runs).toHaveLength(3);
    expect(runs.every((r) => r.status === "queued")).toBe(true);
    const invoice = await prisma.document.findUniqueOrThrow({
      where: { id: "doc-invoice-001" },
      include: { currentVersion: true },
    });
    expect(invoice.currentVersion?.versionNumber).toBe(1);
    expect(invoice.currentVersion?.filename).toBe("invoice-001.pdf");
  });
});

describe("a review racing a new-version upload", () => {
  const extractedDoc = async () => {
    const c = await newDoc();
    await claimRun(prisma, c.runId, "w", 60);
    await persistExtraction(prisma, { runId: c.runId, attempt: 1, workerId: "w", versionId: c.versionId, parsedText: "t", values: values(2) });
    const value = await prisma.extractedValue.findFirstOrThrow({ where: { versionId: c.versionId } });
    return { ...c, valueId: value.id };
  };

  const checkOutcome = async (
    c: { documentId: string; versionId: string; valueId: string },
    rev: PromiseSettledResult<void>,
    up: PromiseSettledResult<unknown>,
  ) => {
    expect(up.status).toBe("fulfilled"); // the upload always gets its slot
    const reviews = await prisma.review.count({ where: { valueId: c.valueId } });
    if (rev.status === "fulfilled") {
      expect(reviews).toBe(1); // reviewed v1 before the new version became current
    } else {
      expect(rev.reason).toBeInstanceOf(VersionNotCurrentError); // never a deadlock or a 500
      expect(reviews).toBe(0);
    }
    const doc = await prisma.document.findUniqueOrThrow({ where: { id: c.documentId } });
    expect(doc.currentVersionId).not.toBe(c.versionId);
    expect(await prisma.documentVersion.count({ where: { documentId: c.documentId } })).toBe(2);
    return rev.status === "fulfilled";
  };

  it("under real contention the review is either kept on v1 or rejected, and nothing else goes wrong", async () => {
    let kept = 0;
    const rounds = 40;
    for (let i = 0; i < rounds; i++) {
      const c = await extractedDoc();
      const [rev, up] = await Promise.allSettled([
        reviewValue(prisma, c.valueId, { action: "approved" }),
        createVersion(prisma, c.documentId, "v2.pdf", pdf()),
      ]);
      if (await checkOutcome(c, rev, up)) kept++;
    }
    expect(kept).toBeGreaterThanOrEqual(0);
    expect(kept).toBeLessThanOrEqual(rounds);
  });

  it("when both wait on the document lock they are serialized and stay consistent", async () => {
    const c = await extractedDoc();
    let releaseLock!: () => void;
    const release = new Promise<void>((r) => (releaseLock = r));
    let lockedResolve!: () => void;
    const locked = new Promise<void>((r) => (lockedResolve = r));
    const holder = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM documents WHERE id = ${c.documentId} FOR UPDATE`;
        lockedResolve();
        await release;
      },
      { timeout: 20000 },
    );
    await locked;

    const rev = reviewValue(prisma, c.valueId, { action: "approved" });
    const up = createVersion(prisma, c.documentId, "v2.pdf", pdf());
    let settled = false;
    void Promise.race([rev, up]).then(() => (settled = true), () => (settled = true));
    await sleep(400);
    expect(settled).toBe(false); // both are blocked behind the lock holder

    releaseLock();
    await holder;
    const [r, u] = await Promise.allSettled([rev, up]);
    await checkOutcome(c, r, u);
  });
});
