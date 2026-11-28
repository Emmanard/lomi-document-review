# Dock Review

PDFs go in, an LLM extracts structured values, and a person reviews every value against the exact passage it came from. When a document is revised, reviews whose evidence did not change are carried over.

Video walkthrough: [Loom](https://www.loom.com/share/c77a07972a894c9f9dc38d4703e11fd3).

The original brief is in [docs/ASSIGNMENT.md](docs/ASSIGNMENT.md). Per-phase notes (what was built, what was verified, decisions and open gaps) are in [docs/progress/](docs/progress/).

## Run it

```bash
cp .env.example .env          # then put your key on the LLM_API_KEY line (see below)
docker compose up -d --build
```

Open `.env` and type your provider key directly after `LLM_API_KEY=`, with nothing after it (no space and no comment: Compose reads everything after the `=` as the value). `LLM_MODEL` is preset to the model id used in the live tests against Google's endpoint; change it only for another provider.

Then open [http://localhost:8080](http://localhost:8080) in a browser.

Compose starts Postgres, Redis, a one-shot `migrate` (migrations plus an idempotent seed of version 1 of the three sample documents), the API (`:3000`), the worker and the web UI (`:8080`, nginx proxying `/api` to the API).

What to click first:

1. The list shows three documents with a progress bar each and what needs attention first.
2. Open the invoice. Click a field: its quote is highlighted in the document text. Approve some values and correct one (a correction needs a value, a note is optional).
3. Click **Upload new version** and choose `fixtures/documents/invoice-001.v2.pdf`. When it finishes, three values read "Carried over from v1" and two (`due_date`, `total_amount`) are pending, each showing its previous value and how it was reviewed.
4. Open the market report: `median_household_income` is a gap with its reason. **Confirm missing** or **Enter value** resolves it.

**With a key set, `docker compose up` calls the provider for the three seeded documents** (a handful of requests). With no key they show *Failed* with a clear configuration message and a Retry button; set the key and run `docker compose up -d` again and the worker requeues them at boot.

**If a provider rejected an earlier key** (the documents show *Failed* with a provider error such as "Please pass a valid API key", not the configuration message), fix `.env`, run `docker compose up -d`, then press **Retry** on each failed document. The boot requeue only covers a missing key.

### Other providers

The extraction adapter uses the OpenAI chat-completions format. Google is the default provider and the only provider tested live.

**Model note.** The pipeline was developed against `gemini-4-hydrogen`. In final testing it returned 429 (quota), and `gemini-3.8-flash` and `gemini-3.6-flash` returned 503 or timed out under load, while `gemini-3.5-flash-lite` responded reliably (about 1 second). If you see the "extraction provider is temporarily unavailable" state, that is the retry path working (the run is queued again with backoff, and **Retry** requeues a failed one); set `LLM_MODEL=gemini-3.5-flash-lite` in `.env` and run `docker compose up -d`. The demo video was recorded with `gemini-3.5-flash-lite`. This reflects one afternoon of testing, and provider load varies.

```bash
# Google (default; the model id used in the live tests)
LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai/
LLM_MODEL=gemini-4-hydrogen
LLM_API_KEY=your-google-key

# OpenRouter
# LLM_BASE_URL=https://openrouter.ai/api/v1
# LLM_MODEL=openrouter-model-id
# LLM_API_KEY=your-openrouter-key

# OpenAI
# LLM_BASE_URL=https://api.openai.com/v1
# LLM_MODEL=openai-model-id
# LLM_API_KEY=your-openai-key
```

The adapter supports providers with different levels of structured-output compatibility. It first tries JSON Schema mode, falls back to JSON mode if the provider rejects it, and then falls back to a plain-text request if JSON mode is also unsupported. The supported response format is remembered for the lifetime of the provider instance.

Temperature is set to `0` where supported. If a provider rejects the temperature parameter, the adapter retries without it.

Responses are parsed defensively: JSON can be extracted from plain prose or fenced code blocks, and surrounding reasoning tags are handled. Provider refusals and content-filter responses are treated as permanent failures. Empty, malformed, truncated, or transient provider responses are handled according to the retry policy.

Regardless of response format, every result is validated with zod and checked against the source document. A structured response is never trusted just because the provider returned valid JSON. See [Hallucination defense](#hallucination-defense).

OpenRouter, OpenAI's own API and other OpenAI-compatible endpoints are expected to work, but have not been tested live.

### Develop and test

```bash
corepack enable && pnpm install
pnpm turbo run build lint typecheck test        # unit tests, no infrastructure
docker compose up -d postgres redis
pnpm test:integration                           # real Postgres and Redis, separate test databases
scripts/chaos.sh                                # kills and floods the stack (see below)
pnpm e2e:live                                   # real provider on the fixtures; needs a key, spends tokens
```

## Layout

```text
apps/api         Express: uploads, reads, reviews, retry
apps/worker      BullMQ consumer, reconciler, extraction runner (its own process)
apps/web         React + Vite + Tailwind (types only from shared)
packages/db      Prisma schema and migrations, the run ledger, queries, seed
packages/shared  zod enums, config, logger, API types; ./queue holds the BullMQ wiring
packages/extraction  PDF parsing, prompt, provider, validation, normalizers, carry-over (pure)
scripts/         chaos.sh, a mock chat-completions server and e2e-live (test tooling)
```

`extraction` knows nothing about Postgres or Redis, so the whole validation and carry-over logic is unit-testable. `db` does not import `extraction`: the worker passes the pure carry-over planner into the persist transaction. The web app imports only types from `shared`, and the shared root never imports BullMQ (a lint rule and a test enforce it; the queue code lives behind the `./queue` subpath).

## Schema

Postgres is the system of record. Nothing a user can see lives only in Redis.

- **documents** (type, title, `current_version_id`) and **document_versions** (the PDF as `bytea`, the parsed text, a version number). Versions are immutable; a new upload is a new version.
- **extraction_runs**: exactly one per version, the durable job ledger: status (`queued`, `extracting`, `extracted`, `failed`), `attempt`, `attempt_limit`, `available_at`, the lease, `last_error`. **llm_calls** keeps the prompt and raw response of every attempt.
- **extracted_values**: one row per version and field, immutable once written. A value is either a normalized value with its evidence and offsets, or a gap with a reason (a CHECK constraint enforces "value is null exactly when there is a gap reason"). `previous_value_id` points at the same field in the base version.
- **reviews**: append-only. Approving or correcting adds a row; the latest wins. A correction lives beside the extracted value, which is never changed. Status (pending, approved, corrected, carried over) and the effective value are derived, not stored.
- **Carry-over** copies the review onto the new value with `carried_from_review_id` pointing back, so history stays intact and "carried over" is visible.

All timestamps come from the database clock (never the client's), because leases and availability depend on it.

## How extraction is coordinated

**Redis holds only a wake-up message**, `{ runId }` with `jobId = runId`. **Postgres holds everything else.** A lost or duplicate message is harmless.

- *Create*: one transaction inserts the version and a `queued` run and moves `current_version_id`; the API then tries to enqueue and only logs on failure. Upload never waits for the model.
- *Claim*: `UPDATE ... WHERE status='queued' AND available_at <= now()` returns the new attempt number or nothing, so exactly one worker wins.
- *Lease and heartbeat*: a claim sets a lease (60s); the worker extends it every 15s. If an update affects no row, ownership was lost and it stops without writing.
- *Fencing*: the result commit is one short transaction whose first statement is `UPDATE ... WHERE id AND attempt AND worker_id AND status='extracting'`. A stale worker gets zero rows and writes nothing; values are inserted with `ON CONFLICT DO NOTHING`, so running a version twice never duplicates anything. No transaction is open during the model call.
- *Failures*: permanent errors (no key, 401/403, an unparseable PDF) fail the run at once. Transient ones (timeout, network, 429, 5xx, invalid model output) go back to `queued` with a backoff of 5s, 20s, 60s, 60s and fail after the fifth attempt (see below). The UI shows `last_error` for both states and a Retry button on failed runs.
- *Reconciler* (worker, on boot and every 15s): moves expired leases back to `queued` (or `failed` when attempts are exhausted) and enqueues every due `queued` run. On boot it first expires leases held by any other worker identity, so a restarted container recovers immediately.
- *Worker death*: the lease expires or the boot sweep fires, the run is requeued, another attempt claims it. BullMQ's own lock and stall checks are shortened (10s and 5s) so the dead worker's job does not linger.
- *Redis loss*: after `FLUSHALL` the queue is empty but every run is still in Postgres; the reconciler re-enqueues anything `queued`, and anything `extracting` finishes (the result is committed in Postgres) or is recovered when its lease lapses. `scripts/chaos.sh` does exactly this against a real stack with a real `redis-cli FLUSHALL`, plus killing the worker mid-call and `docker compose restart` mid-call.

**Single-worker caveat:** the boot sweep expires every other worker's lease, which is correct for one worker container and wrong for several. With more than one worker, the sweep must become lease-aware (or be dropped in favour of lease expiry alone).

**Retries:** the brief sets no retry count; five attempts with the backoff above is a documented configuration default (`MAX_ATTEMPTS`). When the provider is overloaded (HTTP 503 is common on free tiers) a document shows *Queued* with the last error between attempts, then *Failed* with a Retry button; Retry grants another `MAX_ATTEMPTS`.

## Decisions the brief left open

- **A new version while the previous one is still extracting: 409** (`EXTRACTION_IN_PROGRESS`). Queueing or superseding would mean carrying reviews from a version nobody has reviewed yet, or discarding work in flight. A failed current version does allow a new upload. Version numbering is race-safe (document row lock plus a unique constraint).
- **Reviews are append-only**, and a correction is stored beside the value. Nothing is lost and the API and UI are consistent: the effective value is the latest correction, else the extracted value.
- **"Unchanged evidence"**: with `o` the old quote, `n` the new quote and `T` the new document text (all whitespace-normalized), the review carries over if the original extracted values are equal, `o` still occurs in `T`, and either the quotes agree (equal, or one contains the other, which covers a bare versus a label-inclusive quote of the same span) or `o` occurs exactly once in `T`. Containment wins over counting: in the revised invoice the issue date appears twice (the issue line and the "supersedes" sentence) and must still carry over. Comparison uses the extracted values, never a reviewer's correction. Gaps never carry.
- **Gaps are pending and resolvable without evidence.** **Enter value** supplies a value with no quote; **Confirm missing** approves "this really is not in the document", so a legitimately absent field does not stay pending forever.
- **Polling over SSE**: the UI polls every 2 seconds, and only while something is queued or extracting. It is simple, survives restarts and proxies, and the data changes at the speed of an LLM call.
- **PDFs in Postgres**: one system of record, transactional with the rest, trivial to back up. Fine at this size; see the 10,000-document section.
- **An OpenAI-compatible adapter over a vendor SDK**: swapping provider is configuration, and every answer is validated anyway.

## Hallucination defense

The model's output is never trusted. Per field, in order, any failure becomes a gap with a specific reason and nothing else is kept:

1. If the model says it is not found, it is a gap with its reason.
2. The `evidence` quote must occur verbatim in the parsed text of the version being extracted (whitespace runs collapsed, case and punctuation preserved). Offsets are mapped back to the original text, and the stored evidence is the original slice. Otherwise: "Evidence not found verbatim in document text."
3. The `raw_value` must occur inside that evidence. Otherwise: "Value not supported by its evidence quote."
4. A deterministic normalizer (string, date, money, number, percent; money without floating point) applied to the raw value must equal the model's normalized value. Otherwise: "Value could not be verified."

Missing fields become gaps ("Not returned by the model."), unknown fields are dropped, duplicates keep the first. Evidence is validated against, and the review UI shows, the text of that exact version, including after later versions exist.

## How this was built

I worked out the design (architecture, schema, coordination model, carry-over rules) in deliberation with two AI agents, and made the calls where they disagreed. A coding agent then implemented it in phases against the written spec in [AGENTS.md](AGENTS.md). I reviewed each phase's report, tests and screenshots before moving on, and that review caught real problems: a contradictory upload message (from a screenshot) and a broken `.env.example` (from a clean-clone test). A final visual restyle was done in a separate coding session.

Both sessions are in this gist: <https://gist.github.com/Emmanard/20278121384c00330473ff24953ff716>. Emails and an account identifier were replaced with `[email]` and `[REDACTED_ORG]`, and embedded screenshots were removed.

**Interface.** It borrows Lomi's palette and type direction, and the logo mark is adapted from Lomi's own mascot as a nod to the team. The name, layout and components are my own design direction. The UI loads one web font from Google Fonts and falls back to system fonts offline.

## Cut, and next

Cut: authentication, deployment, OCR (scanned PDFs fail with a clear message), pagination, object storage, SSE.

Next: auth and per-user reviews; a worker pool with a lease-aware boot sweep; a "supersede" option for uploads; narrowing the highlight to the value inside a wide quote; per-run observability (metrics and alerts on stuck leases, a debug view of `llm_calls`); a real delete for documents.

## At 10,000 documents

- PDFs to object storage (keep a hash and a key in Postgres); the parsed text can stay in the database or move with them.
- Index and partition `extracted_values` and `reviews` (by document or version); the progress query is already one grouped statement per version, add covering indexes and cursor pagination to the list.
- Queue: several workers with higher concurrency, claims via `FOR UPDATE SKIP LOCKED` instead of one job per message, a lease-aware (not boot-wide) sweep, and sharded queues if one Redis becomes the limit.
- LLM cost and limits: a provider-level rate limiter with a budget, batching, caching by PDF hash, a cheaper model for the first pass.
- UI: cursor pagination, filters ("needs review"), and SSE or WebSockets instead of polling.
- Operations: metrics and alerting on stuck leases, queue age and failure rate, structured logs shipped centrally, backups of Postgres only (Redis is disposable by design).
