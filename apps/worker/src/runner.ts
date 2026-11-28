import {
  claimRun,
  failOrRetryRun,
  heartbeat,
  loadRunContext,
  persistExtraction,
  recordLlmCall,
  type PrismaClient,
} from "@lomi/db";
import {
  PermanentError,
  TransientError,
  buildValues,
  planCarryOver,
  type CallDetails,
  type ExtractionProvider,
} from "@lomi/extraction";
import { backoffSeconds, errorMessage, type FieldConfig, type Logger } from "@lomi/shared";

export interface RunnerConfig {
  leaseSeconds: number;
  heartbeatSeconds: number;
  llmTimeoutMs: number;
}

export interface RunnerDeps {
  prisma: PrismaClient;
  config: RunnerConfig;
  fieldConfig: FieldConfig;
  workerId: string;
  logger: Logger;
  /** Builds the provider for this run; throws a ConfigurationError when not configured. */
  getProvider: () => ExtractionProvider;
  parseText: (pdf: Uint8Array) => Promise<string>;
}

export type RunOutcome = "not-claimed" | "extracted" | "queued" | "failed" | "ownership-lost";

const detailsOf = (err: unknown): CallDetails =>
  err instanceof PermanentError || err instanceof TransientError ? err.details : {};

/**
 * Executes one run: claim, heartbeat, extract, fenced persist. No DB transaction
 * is open during the LLM call, and a catch never leaves the run in extracting.
 */
export async function processRun(deps: RunnerDeps, runId: string): Promise<RunOutcome> {
  const { prisma, config, workerId } = deps;
  const logger = deps.logger.child({ runId });

  const claim = await claimRun(prisma, runId, workerId, config.leaseSeconds);
  if (!claim) {
    logger.debug("run not claimable; acknowledging");
    return "not-claimed";
  }
  const attempt = claim.attempt;
  logger.info("run claimed", { attempt });

  const abort = new AbortController();
  let lost = false;
  const timer = setInterval(() => {
    heartbeat(prisma, runId, attempt, workerId, config.leaseSeconds)
      .then((ok) => {
        if (!ok && !lost) {
          lost = true;
          logger.warn("ownership lost at heartbeat; aborting", { attempt });
          abort.abort();
        }
      })
      .catch((err: unknown) => logger.warn("heartbeat failed", { error: errorMessage(err) }));
  }, config.heartbeatSeconds * 1000);

  let llmStarted: Date | null = null;
  let model = "unknown";
  const timeoutSignal = AbortSignal.timeout(config.llmTimeoutMs);

  try {
    const ctx = await loadRunContext(prisma, runId);
    if (!ctx) throw new PermanentError(`Run ${runId} has no version to extract`);

    const provider = deps.getProvider();
    model = provider.model;
    const text = await deps.parseText(ctx.pdf);

    llmStarted = new Date();
    const response = await provider.extract(
      { documentType: ctx.documentType, fields: deps.fieldConfig[ctx.documentType], text },
      { signal: AbortSignal.any([abort.signal, timeoutSignal]) },
    );
    const latencyMs = Date.now() - llmStarted.getTime();
    logger.info("llm call", {
      attempt,
      model,
      mode: response.meta?.mode,
      status: response.meta?.httpStatus,
      latencyMs,
      outcome: "ok",
    });
    await logLlmCall(deps, { runId, attempt, model, started: llmStarted, prompt: response.prompt, raw: response.rawResponse, error: null });

    const built = buildValues(deps.fieldConfig[ctx.documentType], response.fields, text);
    const values = built.values;
    if (built.unknownFields.length) logger.warn("dropped unknown fields from model output", { fields: built.unknownFields });
    if (built.duplicateFields.length) logger.warn("duplicate fields in model output; kept the first", { fields: built.duplicateFields });
    const committed = await persistExtraction(prisma, {
      runId,
      attempt,
      workerId,
      versionId: ctx.versionId,
      parsedText: text,
      values,
      planCarryOver,
    });
    if (!committed) {
      logger.warn("fenced: persist rejected, result discarded", { attempt });
      return "ownership-lost";
    }
    logger.info("run extracted", {
      attempt,
      values: values.length,
      gaps: values.filter((v) => v.gapReason !== null).length,
    });
    return "extracted";
  } catch (err) {
    if (lost) return "ownership-lost";

    const timedOut = timeoutSignal.aborted;
    const permanent = !timedOut && err instanceof PermanentError;
    const message = timedOut ? `LLM call timed out after ${config.llmTimeoutMs} ms` : errorMessage(err);
    const details = detailsOf(err);
    if (llmStarted) {
      logger.warn("llm call", {
        attempt,
        model,
        mode: details.mode,
        status: details.httpStatus,
        latencyMs: Date.now() - llmStarted.getTime(),
        outcome: "error",
        error: message,
      });
      await logLlmCall(deps, {
        runId,
        attempt,
        model,
        started: llmStarted,
        prompt: details.prompt ?? "",
        raw: details.rawResponse ?? null,
        error: message,
      });
    }
    const status = await failOrRetryRun(prisma, {
      runId,
      attempt,
      workerId,
      error: message,
      permanent,
      backoffSeconds: backoffSeconds(attempt),
    });
    if (status === null) {
      logger.warn("fenced: failure not recorded, ownership is gone", { attempt });
      return "ownership-lost";
    }
    logger.warn("run error", { attempt, permanent, resultingStatus: status, error: message });
    return status;
  } finally {
    clearInterval(timer);
  }
}

async function logLlmCall(
  deps: RunnerDeps,
  c: { runId: string; attempt: number; model: string; started: Date; prompt: string; raw: string | null; error: string | null },
): Promise<void> {
  try {
    await recordLlmCall(deps.prisma, {
      runId: c.runId,
      attempt: c.attempt,
      model: c.model,
      prompt: c.prompt,
      rawResponse: c.raw,
      error: c.error,
      startedAt: c.started,
      finishedAt: new Date(),
    });
  } catch (err) {
    deps.logger.warn("could not record llm call", { runId: c.runId, error: errorMessage(err) });
  }
}
