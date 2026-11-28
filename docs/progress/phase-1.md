# Phase 1 report: data and ledger

Status: complete, not committed. Phase 2 not started.
Run by Emmanuel Omunizua for the Lomi Labs take-home; design decisions are his, the agent is the implementation tool.

## What exists

- **packages/db**: Prisma 6.19.3 schema and one real migration (`20261127000000_init`, generated with `migrate diff`, plus hand-written CHECK constraints). `ledger.ts` (claim, heartbeat, fenced persist, fenced fail/retry, lease expiry, boot sweep, dispatchable runs), `documents.ts` (create document, create version under a document row lock), `queries.ts` (list, detail, progress buckets), `seed.ts` (idempotent), `testing.ts` (per-suite migrated test database).
- **packages/shared**: zod enums, env config (rejects LLM timeout >= lease), JSON logger, retry/backoff (5s, 20s, then 60s), field config loader, status derivation, API types, and a `./queue` subpath (BullMQ queue, job options, Redis connections).
- **packages/extraction**: provider interface, Permanent/Transient/Configuration errors, `createProvider` (fails with a configuration error when `LLM_API_KEY` is empty; the real adapter is not written), a Phase 1 placeholder `toValuesToStore` (no evidence validation or normalization), and a test-only `FakeProvider` under `@lomi/extraction/testing`.
- **apps/api**: Express 5. `POST /documents`, `POST /documents/:id/versions` (409 `EXTRACTION_IN_PROGRESS`), `GET /documents`, `GET /documents/:id?version=N`, `GET /healthz`. Multipart limit 10 MB, mime and `%PDF-` magic check, zod validation, JSON errors. Enqueue after commit with a 1.5s timeout; failure is only logged.
- **apps/worker**: `processRun` (claim, heartbeat, abortable provider call with timeout, `llm_calls` row, fenced persist, fenced failure handling), reconciler (boot sweep, expired leases, enqueue due runs, periodic), BullMQ consumer (job = `{ runId }`, `jobId = runId`, `attempts: 1`).
- **Docker**: root `Dockerfile` (targets `migrate`, `api`, `worker`; prod-only dependencies; non-root), `.dockerignore`, compose services `migrate`, `api` (port 3000, healthcheck), `worker`.
- Not built (by design): PDF parsing (the worker's `parseText` rejects with a permanent error), real LLM adapter, review/progress/retry endpoints, carry-over, UI.

## Gate results

- `pnpm turbo run build lint typecheck test`: 24/24 tasks passed (unit tests: shared 12, extraction 2, web 1).
- `pnpm test:integration` (concurrency 1): db 19, api 14, worker 17, all passed. Ran twice, both green.
- `docker compose down -v && docker compose up -d`: postgres and redis healthy, migrate exited 0 (migration applied, 3 documents inserted), api healthy, worker running.
- Re-running `migrate` afterwards: "No pending migrations", seed inserted 0 and skipped 3.

## What the three seeded documents show (no `LLM_API_KEY`)

All three (`doc-invoice-001`, `doc-lease-001`, `doc-report-001`) end `failed` after attempt 1 (permanent error, no retries), with `lastError` = "LLM_API_KEY is not set: extraction is not configured.", `canRetry: true`, `text: null`, zero values, progress all zeros. The retry endpoint does not exist yet (Phase 3), so retry is not usable yet.

## Integration test coverage (real Postgres and Redis, only the LLM faked)

Upload returns 202 with no worker running (also when enqueue fails or hangs); claim race (12 claimers, one winner); stale worker commit rejected after a newer claim (db level and through `processRun` with a gated provider); expired lease recovered by the reconciler; exhausted lease fails; boot sweep; no duplicate values when a run executes twice (db level and `processRun`); transient retry with backoff then failed on attempt 3, with an `llm_calls` row per attempt; provider timeout is transient; missing key gives visible failed run; Redis flush while queued (before any worker), while queued behind a busy worker, while extracting, with the worker kept running, and flush plus crashed worker; concurrent version uploads give one 202 and one 409 (db and API level); failed current version accepts a new version; per-version text and values stay readable after v2; seed idempotent; CHECK and unique constraints.

## Findings worth knowing

1. **Prisma `@default(now())` is evaluated by the client, not Postgres.** Clock skew between host and DB made fresh runs unclaimable (`available_at <= now()` false). All timestamp defaults now use `dbgenerated("now()")`, so the DB clock is the only clock for leases, availability and review ordering. The migration was regenerated before anything was applied anywhere.
2. **ioredis `enableOfflineQueue: false` breaks its own ready check** (unhandled rejection that would crash api/worker). Producers use `maxRetriesPerRequest: 1` with the default offline queue, plus the API's enqueue timeout.
3. Tests use `FLUSHDB` on Redis db 15, not `FLUSHALL`, so a running dev stack's Redis is not wiped. For these keys the effect is the same.
4. Effective retry delay is backoff rounded up to the next reconcile tick (5s backoff can mean up to ~20s with `RECONCILE_SECONDS=15`).

## Spec deviations and notes

- `documents.current_version_id` has a UNIQUE constraint (needed for the one-to-one relation in Prisma; also true semantically).
- Extra CHECK: `reviews.corrected_value` required when action = corrected.
- `carriedFrom` in the API is the source version number (number); `previous` gained a `version` field, so the UI can show "v1". Spec shapes did not fix these types.
- `GET /documents/:id` returns `text: null` until the version has been extracted.
- `llm_calls` row is written only when the provider was invoked (a configuration failure makes no call, so no row).
- Boot sweep runs on every worker boot (single-worker assumption, to be noted in the README).
- Env: `PORT` added (optional, api). `LLM_MODEL` may be empty until Phase 2.

## Dependencies added (all spec-implied unless noted)

prisma and @prisma/client 6.19.3 (not 7, which needs driver adapters; 8 is only an rc), express 5.3.0, multer 2.5.0 (needed for multipart; not named in the spec), zod 4.6.7, bullmq 5.81.6 (not 6.x, whose ioredis dependency model changed), ioredis 5.11.1 (pinned to BullMQ's), @types/express, @types/multer. pnpm 12 required `allowBuilds` for prisma and msgpackr-extract in `pnpm-workspace.yaml`; pnpm also added `minimumReleaseAgeExclude` entries itself.

## Not covered by tests yet (honest gaps)

- Heartbeat-loss abort path in `processRun` (ownership lost mid-LLM-call at a heartbeat tick).
- Real process kill / `docker compose restart` mid-run and the compose-level FLUSHALL scenario (`scripts/chaos.sh`, Phase 5).
- API/worker startup with Postgres or Redis down; SIGTERM paths.
- Progress SQL with real reviews and the previous/carried-over detail view (Phase 3 tests).

## Decisions for the human

1. Prisma 6.19.3 vs 7/8: kept 6 for stability. OK?
2. `@lomi/shared/queue` subpath puts bullmq and ioredis in `shared` (web must only import the root entry). Alternative: a tiny duplicated queue helper in api and worker.
3. Retry latency (finding 4): accept, or have the worker also schedule a local wake-up when it requeues with a backoff?
4. multer as the multipart library.
5. The dev stack is left running after the clean-up run; Postgres volume holds the three failed runs.

## For Phase 2

Replace `parseText` in `apps/worker/src/main.ts` with unpdf parsing, replace `toValuesToStore` with the four-check pipeline plus normalizers and offsets, implement the OpenAI-compatible adapter behind `createProvider` in `packages/extraction/src/factory.ts`, then `pnpm e2e:live`.

## How to run

```bash
corepack enable
pnpm install
docker compose up -d postgres redis
pnpm turbo run build lint typecheck test
pnpm test:integration
docker compose down -v && docker compose up
```
