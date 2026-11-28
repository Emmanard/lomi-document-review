import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createPrisma, type PrismaClient } from "./client.js";

export interface TestDb {
  url: string;
  prisma: PrismaClient;
  reset(): Promise<void>;
  close(): Promise<void>;
}

const adminUrl = (): string =>
  process.env["TEST_DATABASE_ADMIN_URL"] ?? "postgresql://postgres:postgres@localhost:5432/postgres";

/**
 * Creates a fresh, migrated database named docreview_test_<name> on the test
 * Postgres server. Never touches the development database.
 */
export async function createTestDb(name: string): Promise<TestDb> {
  if (!/^[a-z0-9_]+$/.test(name)) throw new Error("test db name must be [a-z0-9_]+");
  const dbName = `docreview_test_${name}`;
  const admin = createPrisma(adminUrl());
  try {
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin.$executeRawUnsafe(`CREATE DATABASE ${dbName}`);
  } finally {
    await admin.$disconnect();
  }
  const url = new URL(adminUrl());
  url.pathname = `/${dbName}`;
  const databaseUrl = url.toString();

  const require = createRequire(import.meta.url);
  const prismaBin = require.resolve("prisma/build/index.js");
  const schema = join(dirname(fileURLToPath(import.meta.url)), "../prisma/schema.prisma");
  execFileSync(process.execPath, [prismaBin, "migrate", "deploy", "--schema", schema], {
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: "pipe",
  });

  const prisma = createPrisma(databaseUrl);
  return {
    url: databaseUrl,
    prisma,
    reset: async () => {
      await prisma.$executeRawUnsafe(
        "TRUNCATE reviews, extracted_values, llm_calls, extraction_runs, documents, document_versions CASCADE",
      );
    },
    close: async () => {
      await prisma.$disconnect();
    },
  };
}
