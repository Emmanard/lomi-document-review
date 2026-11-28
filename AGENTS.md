# Implementation Spec: Document Review System (Lomi Labs take-home)

Put this file at the repo root as `AGENTS.md` so the coding agent reads it every session.
Source of truth for requirements: the assignment brief, kept at `docs/ASSIGNMENT.md` (Phase 0 moves the original `README.md` there, plus `jd.md` to `docs/jd.md`, unedited; the final `README.md` is written in Phase 5). If this spec and the brief conflict, the brief wins; report the conflict.
If the agent is Claude Code, also create `CLAUDE.md` containing the single line `@AGENTS.md` (Claude Code reads `CLAUDE.md`; Codex reads `AGENTS.md`).

Deadline: Sat 28 Nov 2026 23:59 UTC. Internal target: submitted by 18:30 UTC Sat.

---

## 0. Working rules for the agent

- Greenfield repo. Work in the phases in section 13, one phase per session turn. Stop at the end of each phase, run the gate checks, and report: files changed, gate results, open questions. Do not start the next phase unprompted.
- Do NOT run `git commit`, `git push`, `git reset`, or any history-changing command. The human controls git. Leave changes in the working tree.
- Do NOT read, create, or print `.env` files. Ship `.env.example` with placeholders only. Never hardcode keys, URLs with credentials, or tokens. Never log secrets or full request headers.
- No emojis anywhere (code, comments, logs, README).
- Comments are short and technical. No leftover debug logs. Only intentional logging through one small logger module (JSON lines, level from env).
- Do not add libraries, services, or features outside this spec without asking. If something is ambiguous, ask instead of guessing.
- TypeScript strict mode everywhere. No `any` unless commented why.
- Never hardcode fixture values into production code. The LLM must perform real extraction at runtime.
- No runtime fake-LLM fallback. A fake provider exists only for automated tests and is injected by the test harness. If the API key is missing, extraction fails visibly with a configuration error.

## 1. Scope

Must build: everything in the brief. Cut (state in README): authentication, deployment, OCR, pagination, object storage, SSE. Quote highlighting in the UI is in scope for phase 4 if time allows (offsets are stored from phase 2 regardless).

## 2. Repo layout

```
apps/
  api/        Express + TypeScript: routes, services
  worker/     BullMQ consumer, reconciler, extraction runner (separate process/container)
  web/        React + Vite + TypeScript + Tailwind
packages/
  db/         Prisma schema, migrations, client, seed script
  shared/     zod schemas, API types, field config loader, enums
  extraction/ PDF parsing, provider interface, prompt, validation, normalizers, carry-over (pure, no DB, no Redis)
fixtures/     as provided (copied into the migrate image for seeding)
docker-compose.yml
turbo.json  pnpm-workspace.yaml  package.json  tsconfig.base.json
scripts/chaos.sh
```

Boundaries: `extraction` has no knowledge of Prisma or BullMQ and is fully unit-testable. `api` and `worker` both depend on `db`, `shared`, `extraction`. `web` depends only on `shared` types.

turbo.json must define real tasks: `build` (dependsOn `^build`, outputs `dist/**`), `lint`, `typecheck`, `test` (unit tests, no infra needed), `test:integration` (needs Postgres and Redis). Root scripts call turbo. `pnpm turbo run build lint typecheck test` must pass from a clean clone.

## 3. Environment variables (document in `.env.example`, placeholders only; comments on their own lines, never after a value)

```
DATABASE_URL=postgresql://postgres:postgres@postgres:5432/docreview
REDIS_URL=redis://redis:6379
# default: Google's OpenAI-compatible endpoint
LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai/
# alternative: LLM_BASE_URL=https://openrouter.ai/api/v1
# the model id used in the live tests against Google's endpoint
LLM_MODEL=gemini-4-hydrogen
# empty by default; the value is everything after "=", so never put a comment on the same line
LLM_API_KEY=
LLM_TIMEOUT_MS=45000
LEASE_SECONDS=60
HEARTBEAT_SECONDS=15
RECONCILE_SECONDS=15
MAX_ATTEMPTS=5
LOG_LEVEL=info
```

The LLM adapter is OpenAI-compatible (chat completions with JSON schema response format where supported, falling back to JSON mode; temperature 0, retried once without it if the provider rejects it; always validated with zod afterwards). Google's OpenAI-compatible endpoint is the default and OpenRouter is the documented alternative. Provider swap = change env only.

## 4. Database schema (Prisma, real migrations, no `db push`)

Postgres is the system of record. All timestamps `timestamptz`.

**documents**
- `id` text PK (seed uses manifest ids like `doc-invoice-001`; uploads use `doc-<uuid>`)
- `type` enum `invoice | lease | market_report`
- `title` text
- `current_version_id` uuid null (FK, set in the same transaction that creates the version)
- `created_at`

**document_versions**
- `id` uuid PK, `document_id` FK, `version_number` int, `filename`, `pdf` bytea, `parsed_text` text null (set by worker), `created_at`
- UNIQUE (`document_id`, `version_number`)

**extraction_runs** (the durable job ledger; exactly one per version)
- `id` uuid PK, `version_id` uuid UNIQUE FK
- `status` enum `queued | extracting | extracted | failed`
- `attempt` int default 0 (monotonic; the single authoritative attempt count, also used for fencing)
- `attempt_limit` int default 5 (set from `MAX_ATTEMPTS` when the run is created; a manual retry sets it to `attempt + MAX_ATTEMPTS`)
- `available_at` timestamptz default now() (earliest time a queued run may be claimed; used for retry backoff)
- `worker_id` text null, `lease_expires_at` timestamptz null
- `last_error` text null, `started_at`, `completed_at`, `created_at`

**llm_calls** (debuggability; one row per attempt)
- `id`, `run_id` FK, `attempt` int, `model`, `prompt` text, `raw_response` text null, `error` text null, `started_at`, `finished_at`

**extracted_values** (immutable after insert)
- `id` uuid PK, `version_id` FK, `field` text, `field_type` text
- `raw_value` text null, `value` text null (normalized), `evidence` text null, `evidence_start` int null, `evidence_end` int null
- `gap_reason` text null
- `previous_value_id` uuid null (FK to the same field in the base version, set for every value that has a base)
- UNIQUE (`version_id`, `field`)
- CHECK: (`value` IS NULL) = (`gap_reason` IS NOT NULL)

**reviews** (append-only)
- `id` uuid PK, `value_id` FK, `action` enum `approved | corrected`
- `corrected_value` text null (required when action = corrected), `note` text null
- `carried_from_review_id` uuid null FK
- `created_at`

Derived status of a value (never stored): look at its latest review (order by `created_at`, then `id`).
- no review: `pending`
- review with `carried_from_review_id` not null: `carried_over`
- review action approved: `approved`; corrected: `corrected`

Document-level status is derived from the current version's run. Do not store a status on `documents`.

## 5. Extraction run state machine and worker

States: `queued -> extracting -> extracted | failed`. `failed -> queued` only via manual retry.

BullMQ carries only `{ runId }` with `jobId = runId`, `attempts: 1`, `removeOnComplete: true`, `removeOnFail: true`. Retries are owned by Postgres, not BullMQ. A duplicate or lost message must be harmless.

**Create (API, one transaction):** insert version (version_number = max+1, row-lock the document row first), insert run (`queued`), update `documents.current_version_id`. After commit, try to enqueue; on failure just log (the reconciler will enqueue).

**Claim (atomic):**
```sql
UPDATE extraction_runs
SET status='extracting', attempt=attempt+1, worker_id=$w,
    lease_expires_at=now()+make_interval(secs=>$lease), started_at=COALESCE(started_at, now())
WHERE id=$1 AND status='queued' AND available_at <= now()
RETURNING attempt;
```
Workers claim `queued` runs only. Expired `extracting` runs are moved back by the reconciler, never claimed directly. Zero rows returned means someone else owns it or it is not yet available: acknowledge the job and do nothing.

**Heartbeat:** every `HEARTBEAT_SECONDS`, `UPDATE ... SET lease_expires_at=... WHERE id=$1 AND attempt=$a AND worker_id=$w AND status='extracting'`. Zero rows means ownership lost: abort without writing anything.

**Execute (no DB transaction held open during the LLM call):**
1. Load PDF, parse text (once; deterministic), keep in memory.
2. Call provider with timeout (must be shorter than the lease). Insert an `llm_calls` row with prompt and raw response (also on error).
3. Validate (section 7), compute carry-over decisions (section 8).
4. Persist in ONE short transaction:
   - `UPDATE extraction_runs SET status='extracted', completed_at=now() WHERE id=$1 AND attempt=$a AND worker_id=$w AND status='extracting' RETURNING id` (zero rows: roll back and discard; this is the fencing check, and it must run first so the row lock is held before any insert). Do not additionally require an unexpired lease at commit: if no newer attempt has claimed the run, the result is valid and discarding it wastes an LLM call
   - set `document_versions.parsed_text` if null
   - insert `extracted_values` with `ON CONFLICT (version_id, field) DO NOTHING`
   - insert carried-over `reviews`

**Failure handling:**
- Permanent errors fail immediately with a clear message and no retries: missing API key, provider 401/403, PDF parse error (parsing is deterministic, so retrying is pointless).
- Transient errors (timeout, network error, 429, 5xx, a whole LLM response that is not valid JSON or fails the zod schema): if `attempt < attempt_limit` set `queued` with `available_at = now() + backoff` (5 seconds after attempt 1, 20 seconds after attempt 2, 60 seconds after each later attempt), store `last_error`; otherwise `failed`. That is five total attempts by default (`MAX_ATTEMPTS`; the brief sets no retry count). The UI must show `last_error` for both queued-after-error and failed.
- Per-field validation failures are never run failures: they become gaps (section 7).
- All writes are fenced by `attempt` and `status='extracting'`. A catch block must never leave a run in `extracting`.

**Reconciler** (worker process, on boot and every `RECONCILE_SECONDS`):
1. On boot only: `UPDATE extraction_runs SET lease_expires_at=now() WHERE status='extracting' AND worker_id IS DISTINCT FROM $self` (single-worker deployment; note the multi-worker caveat in README), then run steps 2 and 3 immediately instead of waiting for the next tick.
2. Expired leases: `status='extracting' AND lease_expires_at < now()` -> `queued` with `available_at=now()` and `last_error='lease expired'` if `attempt < attempt_limit`, otherwise `failed`. Only the reconciler performs this transition.
3. Enqueue every `queued` run whose `available_at <= now()` to BullMQ with `jobId = runId` (no-op if already present). Postgres, not the job id, is the idempotency guarantee.
This must work after `FLUSHALL` both with a restart and while the worker keeps running.

**Manual retry:** only if the current version's run is `failed`: set `attempt_limit = attempt + MAX_ATTEMPTS`, set `queued` with `available_at=now()`, keep `attempt` monotonic, enqueue. If already `extracted`, return 200 as a no-op. Otherwise 409.

## 6. API contracts

JSON errors: `{ "error": "<CODE>", "message": "<text>" }`. Validate all inputs with zod. Multipart upload limit 10 MB, PDF mime and magic-bytes check.

- `POST /documents` (multipart: `type`, `file`, optional `title`) -> 202 `{ documentId, versionId, versionNumber, status: "queued" }`. Never waits for the LLM.
- `POST /documents/:id/versions` (multipart: `file`) -> 202 same shape. 409 `EXTRACTION_IN_PROGRESS` if the current version's run is `queued` or `extracting`. Allowed if the current version is `failed` (carry-over base is then the latest earlier extracted version). Must be race-safe (document row lock plus the unique constraint).
- `GET /documents` -> list: id, title, type, currentVersion, status, progress counts, lastError.
- `GET /documents/:id?version=N` (default current) -> `{ id, type, title, currentVersion, versions: [{number, status, createdAt}], version: { number, status, attempt, lastError, canRetry }, text, values: [ { id, field, fieldType, rawValue, value, evidence, evidenceStart, evidenceEnd, gapReason, status, effectiveValue, review: { action, correctedValue, note, createdAt, carriedFrom } | null, previous: { value, review } | null } ] }`. `text` is that version's own parsed text.
- `POST /documents/:id/retry` -> see section 5.
- `POST /values/:id/review` body `{ action: "approve" | "correct", value?: string, note?: string }`. `correct` requires a non-empty `value`; note optional. Works for gaps too (supplies a value, no evidence required, shown as having no source quote). Only values of the document's current version are reviewable (409 `VERSION_NOT_CURRENT` otherwise); older versions stay readable. Returns the updated value.
- `GET /documents/:id/progress?version=N` -> `{ pending, approved, corrected, carriedOver, total }`, mutually exclusive buckets: pending = no review (includes unresolved gaps); carriedOver = latest review has a carried_from; approved/corrected = latest review is a fresh one. `pending + approved + corrected + carriedOver = total`.
- `GET /healthz`.

## 7. Extraction pipeline (packages/extraction)

Field list per type comes from `fixtures/expected-fields.json` (loaded through `shared`; copy it into the images).

**PDF parsing:** try `unpdf` first, `pdfjs-dist` if needed. Acceptance: works in Docker, extracts all four fixtures, consistent output across repeated parses. Normalize line endings to `\n`. Parse failure is a permanent error: the run fails immediately (section 5) and can be retried manually.

**Prompt:** system message says extract only from the supplied text; for each expected field return `{ field, raw_value, normalized_value, evidence, not_found_reason }`; `evidence` must be copied character for character from the text and must include the field label when one exists (for example `Due Date: 2025-10-14`, not `2025-10-14`); `raw_value` must be a substring of `evidence`; if a field is not in the text, set all of raw_value, normalized_value, evidence to null and give a reason; never guess or infer. Temperature 0. Return one JSON object `{ "fields": [...] }`. Include the type's field names and types, and the normalized formats below.

**Whole-response validation (zod):** invalid JSON or schema -> run error (retryable). Drop unknown fields (log). Missing expected fields become gaps ("not returned by the model"). Duplicate fields: keep the first, log the rest.

**Per-field validation, in order. Any failure produces a gap (value null) with a specific reason and nothing else kept:**
1. If the model reports not found: gap with its reason (or a default).
2. `evidence` must occur in the version's parsed text, comparing with runs of whitespace collapsed to a single space on both sides; case and punctuation preserved. Compute `evidence_start/end` offsets in the ORIGINAL text via an index map. Failure reason: "Evidence not found verbatim in document text."
3. `raw_value` must occur inside `evidence` (same whitespace rule). Reason: "Value not supported by its evidence quote."
4. Deterministic `normalize(field_type, raw_value)` must equal `normalized_value`. Reason: "Value could not be verified."
Store `value = normalized` and `raw_value`.

**Normalizers (only these types):**
- string: trim, collapse whitespace.
- date: accept `YYYY-MM-DD`, `Month D, YYYY`, `D Month YYYY` -> `YYYY-MM-DD`.
- money: strip currency symbol and thousands separators, keep exactly two decimals -> `5230.29`.
- number: digits only -> `24`.
- percent: strip `%` -> `4.2`.
No floats for money; use string handling.

Keep `evidence validation` and `normalization` and `carry-over matching` as separate pure functions with their own unit tests.

## 8. Carry-over (packages/extraction, called by the worker at persist time)

Base version = the latest earlier version (by version_number) whose run is `extracted`. If none, no carry-over.

For each new non-gap value N with a base value O of the same field:
- Set `N.previous_value_id = O.id` (always, when a base exists).
- Let R = O's latest review. If none, nothing to carry.
- Compare the ORIGINAL extracted normalized values of O and N (never the reviewer's corrected value). They must be equal.
- Let o = whitespace-normalized O.evidence, n = whitespace-normalized N.evidence, T = whitespace-normalized new version text. Evidence is unchanged when O is not a gap and: `o` occurs in `T` AND ( `n == o` OR `n` contains `o` OR `o` contains `n` OR `o` occurs exactly once in `T` ).
- If value equal AND evidence unchanged: insert a review copy `{ action: R.action, corrected_value: R.corrected_value, note: R.note, carried_from_review_id: R.id }` on N.
- Otherwise N stays pending and the UI shows `previous` (value plus its review).
- Gaps never carry; if the old value had a review it is shown as `previous`.

Why this form: the LLM may quote a different span for the same fact on a second run (`2025-09-14` vs `Issue Date: 2025-09-14`), and in the revised invoice the date `2025-09-14` appears twice (once in the issue date line, once in the "supersedes" sentence). Containment and equal-quote checks must win over occurrence counting, or `issue_date` wrongly goes pending.

## 9. Review UI (apps/web)

- Document list: title, type, current version, status chip (queued, extracting, extracted, failed), progress ("2 pending, 1 approved, 0 corrected, 3 carried over"). Rows needing attention (pending > 0 or failed) visually first. Upload form (type plus file).
- Detail view, top to bottom: header with status, version selector (old versions read-only), banner "N values need review" or the failure message with a Retry button; "Upload new version" button (shows the 409 message when blocked); value cards sorted pending first, then gaps, then carried-over, then reviewed.
- Each card: field name, status badge (Pending, Approved, Corrected, Carried over, Gap), value, source quote beside it, Approve and Correct (value required, note optional). Gaps show their reason prominently plus a Correct action. Changed values show "Previous: <value> (approved/corrected, v1)" beside them. Carried-over values show "Carried over from v1".
- Document text panel for that version; clicking a card scrolls to and highlights its quote using stored offsets (fall back to a string search; skip if not found).
- Polling: 2 seconds while the list or detail contains any `queued` or `extracting` run, otherwise off. Simple fetch hook, no extra data library needed.
- Clarity over polish: a reviewer sees what needs attention within five seconds.

## 10. Docker Compose (`docker compose up` from a clean clone must work)

Services: `postgres` (volume, healthcheck), `redis` (no persistence: `--save "" --appendonly no`, to prove it is disposable; healthcheck), `migrate` (one-shot: `prisma migrate deploy`, then idempotent seed: read `fixtures/documents.json`, insert each document with its given id and version 1 only plus a `queued` run, `ON CONFLICT DO NOTHING`; no Redis needed, the reconciler enqueues), `api` and `worker` (depend on `migrate` completed successfully and on healthy deps, `restart: unless-stopped`), `web` (nginx serving the Vite build, proxying `/api` to `api`). API and worker must retry their Postgres and Redis connections on startup and after drops. `LLM_API_KEY` etc. come from compose variable substitution (`${LLM_API_KEY:-}`), so a missing key does not break startup.

## 11. Tests

Unit (`pnpm test`, no infra): evidence validation (valid, fabricated, whitespace-collapsed, case-changed, offsets correct), raw-value-in-evidence, normalizers per type, carry-over matcher (equal quote; label-inclusive versus bare quote; value changed; old quote gone; duplicate-occurrence case like the `2025-09-14` example; corrected value preserved), PDF parsing of all four fixtures, status derivation and progress bucket arithmetic.

Integration (`pnpm test:integration`, real Postgres and Redis; only the LLM is faked and injected): upload returns 202 immediately; run to `extracted`; fabricated evidence stored as gap; missing field stored as gap; running the same version twice creates no duplicate values; two concurrent claims, one winner; stale worker commit rejected after lease expiry (fencing); worker killed mid-run is recovered by the reconciler; `FLUSHALL` while queued and while extracting, then recovery to `extracted`; failure becomes `failed` and retry works; no API key gives a visible config failure; concurrent version upload gives 409, and two simultaneous uploads create exactly one new version; invoice v1 reviewed then v2 uploaded gives exactly 3 carried over (`invoice_number`, `issue_date`, `vendor_name`) and 2 pending (`due_date`, `total_amount`) with previous values shown; v1 values and reviews remain readable after v2 exists, with v1's own text; review approve and correct persist and the effective value derives correctly.

Live (not in CI, `pnpm e2e:live`, needs a real key): extract all three fixture types with the real provider and print results; assert invoice and lease values with tolerant comparison, and assert the market report's `median_household_income` is a gap (it is not in the document). Then upload invoice v2 and assert 3 carried over, 2 pending.

`scripts/chaos.sh`: with the stack up, upload a document, `docker compose kill worker` mid-run, restart, wait, assert `extracted`; then `redis-cli FLUSHALL`, restart the stack, assert nothing lost and no document stuck.

## 12. Fixture facts (for live/e2e assertions only, never for production code)

- invoice v1: invoice_number `INV-2025-0847`; issue_date `2025-09-14`; due_date `2025-10-14`; vendor_name Meridian Office Supplies LLC; total_amount `5230.29` (the "Total Due" line, not Subtotal).
- invoice v2: due_date `2025-11-13`; total_amount `6126.45`; the other three unchanged. "Net 60" and the chair quantity changed but are not extracted fields.
- lease: tenant_name Dana Okafor; monthly_rent `2350.00`; security_deposit `3525.00`; lease_start `2025-03-01`; term_months `24`.
- market report: report_quarter `Q3 2025`; market_area Eastport-Harborview Submarket; vacancy_rate `4.2`; average_rent_1br `1985.00`; year_over_year_rent_growth `3.8`; median_household_income is NOT present: must be a gap with a reason.

## 13. Phases and gates

**Phase 0 - scaffold.** Monorepo, turbo tasks, tsconfig, lint config, `.env.example`, `.gitignore` (includes `.env`), compose with postgres and redis. Gate: `pnpm turbo run build lint typecheck test` passes; `docker compose up postgres redis` is healthy.

**Phase 1 - data and ledger.** Prisma schema and migration, seed, `migrate` service, API upload/list/get endpoints, worker with claim, heartbeat, reconciler, BullMQ wiring, provider interface with a trivial test-only fake. Gate: integration tests for upload, claim race, fencing, reconciler, `FLUSHALL` recovery, no duplicate values.

**Phase 2 - real extraction.** PDF parsing, prompt, OpenAI-compatible provider, validation, normalizers, offsets, `llm_calls` persistence, failure and retry behavior. Gate: unit tests; `pnpm e2e:live` on the three v1 fixtures (human provides the key locally).

**Phase 3 - review and versions.** Review endpoint, derived status, progress, version upload with 409, carry-over, retry endpoint, versioned reads. Gate: the invoice v2 integration test (3 and 2), old-version reads, concurrent upload test.

**Phase 4 - UI.** List, detail, review actions, gaps, previous/carried-over display, polling, highlighting if time allows. Gate: manual checklist walk-through against a running stack.

**Phase 5 - hardening and docs.** `chaos.sh`, `docker compose down -v && docker compose up` from clean, fix flakiness, write README. Gate: full clean-clone run; all tests green.

**Phase 6 - submission (human).** Public repo, README check, export agent session logs to a public Gist (one file per session), optional video, open every link in a private window, submit at submit.lomilabs.ai.

## 14. README outline (write it in phase 5, short, for an engineer joining)

1. Run it and what to click first (clean `docker compose up`, set `LLM_API_KEY`, open the list, find the invoice, upload `invoice-001.v2.pdf`).
2. Monorepo layout and why (boundaries above).
3. Schema and why (versions immutable, values immutable per version, reviews append-only, carry-over as copied reviews with a pointer back).
4. Extraction coordination: what lives in Redis (only a wake-up message with the run id), what lives in Postgres (everything else), leases, fencing, reconciler, failure and `FLUSHALL` behavior.
5. Open decisions and choices: 409 over supersede/queue and why; append-only corrections; "unchanged evidence" definition (section 8); gaps as pending and correctable without evidence; polling over SSE; PDFs in Postgres; OpenAI-compatible adapter.
6. Evidence and hallucination defense (the four checks).
7. What was cut and what is next (auth, deployment, OCR, supersede, object storage, per-run observability).
8. At 10,000 documents: object storage for PDFs, partitioned or indexed values table, queue sharding and worker concurrency with `SKIP LOCKED` claims, LLM cost and rate limiting, batching, cursor pagination, SSE or websockets, metrics and alerting on stuck leases.
