import { createLogger, fixturesDir, loadConfig } from "@lomi/shared";
import { createPrisma } from "./client.js";
import { seedFixtures } from "./seed.js";

const config = loadConfig();
const logger = createLogger(config.logLevel, { service: "seed" });
const prisma = createPrisma(config.databaseUrl);

try {
  await seedFixtures(prisma, fixturesDir(), logger, { attemptLimit: config.maxAttempts });
} catch (err) {
  logger.error("seed failed", { error: err instanceof Error ? err.message : String(err) });
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
