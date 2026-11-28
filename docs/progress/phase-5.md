# Phase 5 report: hardening and docs

Status: complete, not committed. Phase 6 (submission) is yours.
Run by Emmanuel Omunizua for the Lomi Labs take-home; design decisions are his, the agent is the implementation tool.

## Decisions applied

- **MAX_ATTEMPTS default 5**, backoff 5s, 20s, 60s, 60s. `backoffSeconds` already returned 60 for every later attempt, so the schedule needed no code change.
  - *Latent bug found and fixed:* `MAX_ATTEMPTS` was only read by manual retry; a run created by an upload or the seed got the column default (3) whatever the environment said. Creation now passes `attemptLimit` (API uploads and versions, and the seed), and a new migration (`20261128000000_attempt_limit_default_5`) sets the column default to 5. Config default, Compose, `.env.example`, AGENTS.md (sections 3, 4 and 5), `e2e-live` and the affected tests were updated. A new API test asserts the injected value is what the run gets.
- `docs/progress` stays in the repo; the README links it.
- Chaos runs on a fresh `down -v` stack, in its own compose project (`lomi-chaos`) so the stack you use is never touched.
- Clean-start check from an exported copy of the working tree; the race test was added.

## Chaos: `scripts/chaos.sh`

Test tooling, not application code: `scripts/mock-llm.mjs` (a small OpenAI-compatible server: configurable delay, scripted valid answers for the three fixture types read from the document text in the prompt, scriptable 503s, `/__control` and `/__stats`) and `scripts/chaos-lib.mjs` (JSON helpers so the shell script needs no jq). The stack reaches the mock only through `LLM_BASE_URL`; nothing in the apps changed for it. I checked the mock's answers through the real parser and the full validation pipeline for all four fixture PDFs (every value passes, `median_household_income` is a gap).

The script starts a fresh project, waits for the seeded documents to extract through the mock, then:

- **A. kill the worker mid-extraction** (`docker compose kill worker` while a provider call is in flight): the document is visibly `extracting`, then after the worker restarts it ends `extracted` on attempt 2 with exactly 5 distinct values.
- **B. real `redis-cli FLUSHALL` while a run is extracting, then `docker compose restart` of the whole stack**: replies `OK`; the document ends `extracted`; a snapshot of every extracted value id, status and review taken before the flush is identical afterwards (21 values, including a review made through the API); no document is stuck.
- **C. FLUSHALL with the worker running, one run extracting and a second queued behind it** (its wake-up message is the one lost): both end `extracted` on attempt 1 without a restart (the reconciler re-enqueues the lost one); the earlier snapshot is unchanged (26 values).
- **D. `docker compose restart` while a call is in flight**: ends `extracted` (attempt 2). If it ever ended `failed` the script requires it to be retryable and retries it.

It passed twice (the second time after strengthening scenario C). It needs ports 3000, 5432 and 6379 free (it says so and exits otherwise) and does not touch your running stack's data; it removes its own stack and the mock on exit unless `CHAOS_KEEP=1`.

**Finding from the SIGTERM test (fixed):** after a worker dies, BullMQ keeps its job "active" until the lock expires and the stall checker runs (defaults about 30s plus 30s). The reconciler's re-enqueue of the same job id is a no-op meanwhile, so recovery waited a minute. The Postgres side was already correct (lease or boot sweep requeues the run); only the wake-up was delayed. The queue worker now uses `lockDuration` 10s and `stalledInterval` 5s (a comment explains that correctness does not depend on it). Without this change the new SIGTERM test failed at its 30s wait.

## Tests added

- **A review racing a new-version upload** (`packages/db/test/ledger.itest.ts`, real Postgres): 40 rounds of a concurrent review and upload: the upload always gets its slot, the review is either kept on v1 or rejected with `VERSION_NOT_CURRENT`, never a deadlock or another error, and the document, version count and review count are consistent each time. A second test holds the document row lock in a transaction, starts both operations, shows both are blocked, releases the lock and checks they serialize consistently.
- **Process-level tests** (`apps/worker/test/process.itest.ts`): the built worker and API run as real child processes against the test Postgres and Redis with the mock provider; TCP proxies stand in for a dependency that is down at startup and then returns.
  - Worker SIGTERM mid-extraction: exits with code 0, the run is left `extracting` (not failed, no values), a new worker's boot sweep recovers it and it ends `extracted` on attempt 2.
  - Worker SIGTERM when idle: exits promptly with code 0.
  - Worker with Postgres down at start: logs "waiting for postgres", stays alive, connects when the proxy opens, then extracts a run.
  - Worker with Redis down at start: stays alive, the queued run is recovered once Redis returns.
  - API with Postgres down at start: stays alive, serves `/healthz` when Postgres returns.
  - API with Redis down at start: still accepts an upload with 202 within seconds and leaves the run queued.
- `docker compose restart` mid-extraction is chaos scenario D (it needs Docker, so it is not a vitest test).
- Config default (5), backoff for the fourth attempt, five-attempt exhaustion with the 5s/20s/60s/60s schedule checked against `available_at`, and the db default of five.
- `turbo.json`: `test:integration` now depends on the package's own `build`, because the process tests run the compiled apps.

## Clean-start check

I exported `git ls-files -co --exclude-standard` (151 files; no `.env`, `node_modules`, `dist` or `.turbo`) to a temporary directory, stopped the main stack, and ran `docker compose -p lomi-clean` there.

- **Without a key** (`LLM_API_KEY` empty): migrate, api, worker and web came up healthy; all three seeded documents ended `failed` with "LLM_API_KEY is not set: extraction is not configured."
- **With a key** (the mock standing in for a provider, so no real key was used): recreating api and worker with the key set made the worker log "requeued runs that failed for a missing API key" (3 runs) with no manual retry.
- **A real failed state and a real Retry, on the real stack, using the mock's scripted 503s** (`MAX_ATTEMPTS=2` so it fails quickly): the invoice went queued-after-error and extracting, then `failed` ("LLM provider returned HTTP 503 ...") with a Retry button; after the mock was switched back to healthy, Retry led to queued, extracting (attempt 4, the budget extends and `attempt` stays monotonic), then extracted with 5 values. The other two documents extracted too.
- **The stale 409 message on the real stack:** a blocked upload while the version was queued/extracting showed the message; on extracting to failed it disappeared; after Retry it did not come back; a new blocked upload while extracting showed it again; on extracting to extracted it cleared and stayed cleared. A DOM observer recorded 0 moments where the message sat beside a non-extracting banner.
- Screenshots of the failed state, the Retry flow and the 409 message are in a scratchpad folder (paths are in the report message; they are not described here).
- Afterwards the clean project, its volume, its images and the exported copy were removed, and the main stack was rebuilt and restarted: your data is intact (invoice at v2 with 3 carried over and 2 pending, the lease pending, the market report with its correction) and the new migration applied.

## README

`README.md` is written for an engineer joining: how to run it and what to click first (including `invoice-001.v2.pdf`), other OpenAI-compatible providers, layout, schema, how extraction is coordinated (Redis versus Postgres, leases, fencing, reconciler, Redis loss and worker death), the open decisions (409, append-only reviews, unchanged evidence, gaps and Confirm missing, polling, PDFs in Postgres, the adapter), the four-check defense, the live-call note for `docker compose up` with a key, the 503 and five-attempt behaviour, the single-worker boot-sweep caveat, what was cut and what is next, the 10,000-document list, and links to `docs/ASSIGNMENT.md` and `docs/progress/`.

## Final gate

- `pnpm turbo run build lint typecheck test`: 24/24 (unit tests: shared 15, extraction 165, web 42). `pnpm typecheck:scripts` and `eslint scripts` clean (I added Node globals for `scripts/*.mjs` to the ESLint config).
- `pnpm test:integration`: db 21, api 31, worker 45, all passing.
- `scripts/chaos.sh`: passed.
- No flake seen in this phase's integration runs (the Phase 2 unexplained rejection did not recur; the process-level error logger is still in the apps).

## Review of what is in the tree

`git status` shows only the intended changes: the MAX_ATTEMPTS plumbing and migration, the queue-worker tuning, tests, `README.md`, `scripts/chaos.sh`, `scripts/chaos-lib.mjs`, `scripts/mock-llm.mjs`, `turbo.json` and `eslint.config.js`. I searched every tracked and non-ignored file for secrets and identifiers:

- No API keys, tokens or private keys; no local absolute paths, session ids or scratch paths; only `.env.example` is tracked (your `.env` exists locally, is ignored, and was never read).
- **Two identifiers you may want to decide on before publishing:** `AGENTS.md` (Phase 6 line) contains your submission email address, and the first four `docs/progress` files say "Run by Emmanuel Omunizua". Neither is a secret, but both are personal details in a public repo. Phase 5's note carries the name too, by the same convention. Remove or keep as you prefer.

## Known gaps and honest caveats

- The boot sweep is still single-worker only (documented in the README); a second worker container would have its live leases expired by the first one's boot.
- Chaos kills and restarts at the container level; it does not kill Postgres mid-transaction or partition the network. Scenario C exercises a lost queued message; there is no test of a Redis outage lasting longer than a lease.
- The process-level tests use a TCP proxy to emulate "down at startup"; they do not cover a dependency dying mid-run.
- The mock provider only answers for the fixture document shapes; it is test tooling, not a general fake.
- Reviews are not authenticated; "who reviewed" is not recorded (auth was cut).
- `docker compose up` with a key set makes live provider calls for the seeded documents (documented in the README).

## Before you submit (Phase 6, yours)

Public repo, run the README top to bottom once on a clean clone, export the session logs to a public gist (one file per session), optional video, open every link in a private window, submit from the portal.
