# Phase 3 report: review, versions, carry-over

Status: complete, not committed. Phase 4 (UI) not started. `pnpm e2e:live` was extended but NOT run.
Run by Emmanuel Omunizua for the Lomi Labs take-home; design decisions are his, the agent is the implementation tool.
Items 1-6 from the Phase 2 review are recorded in `docs/progress/phase-2.md`.

## What was built

- **Review endpoint** `POST /values/:id/review` (JSON): `{ action: "approve" | "correct", value?, note? }`. `correct` needs a non-empty (trimmed) `value`; `note` is optional (max 2000). Reviews are appended, never edited: the latest by `created_at`, then `id`, decides the status. Works on gaps (a correction supplies a value with no evidence; `value` stays null and the gap reason stays visible). Only the document's current version is reviewable: `409 VERSION_NOT_CURRENT`. The document row is locked first so a review and a new-version upload serialize. Returns the updated value in the same shape as `GET /documents/:id`.
- **Derived status and effective value** (shared, pure): pending, approved, corrected, carried_over (a latest review with `carried_from_review_id`); `effectiveValue` is the correction if the latest review is a correction, else the extracted value.
- **Progress** `GET /documents/:id/progress?version=N`: `{ pending, approved, corrected, carriedOver, total }`, mutually exclusive, one SQL over each value's latest review; all zeros before extraction; the list endpoint uses the same query.
- **Retry** `POST /documents/:id/retry`: current version only. Failed: `attempt_limit = attempt + MAX_ATTEMPTS`, status queued, `available_at = now()`, `attempt` untouched, enqueued, `200 { status: "queued" }`. Extracted: `200 { status: "extracted" }` no-op. Queued or extracting: `409 RETRY_NOT_ALLOWED`. Done in one transaction under the document row lock with a conditional UPDATE, so two racing retries requeue once (the loser gets 409, tested).
- **Versioned reads**: `GET /documents/:id?version=N` returns that version's own parsed text, values, derived status, review (with `carriedFrom` = source version number) and `previous` (`value`, `version`, `review`). Older versions stay readable and unchanged.
- **Carry-over** (section 8): pure planner in `packages/extraction/src/carry-over.ts` (`evidenceUnchanged`, `shouldCarryOver`, `planCarryOver`, each with unit tests). It runs inside the SAME fenced persist transaction: after the fence update, `persistExtraction` loads the base version (latest earlier version whose run is `extracted`) with each value's latest review, calls the planner, inserts the values with `previous_value_id`, then inserts copied reviews (`action`, `corrected_value`, `note` preserved, `carried_from_review_id` = the source review). `db` never imports `extraction`: the worker passes the planner in (`planCarryOver` is a function-typed field of the persist input), keeping the package boundaries from the spec.
  - Comparison uses the ORIGINAL extracted normalized values, never a reviewer's correction (tested both ways).
  - "Unchanged evidence" is exactly the spec's rule: `o` occurs in the new text AND (`n == o` or `n` contains `o` or `o` contains `n` or `o` occurs exactly once). Whitespace-normalized on all three. Gaps never carry (old gap or new gap).
  - Idempotent: only fields not already stored get a previous pointer and a carried review, so a re-run adds nothing (tested).
- Progress/timestamps all use the database clock (the Phase 1 `dbgenerated("now()")` change), including review ordering.

## Gate results

- `pnpm turbo run build lint typecheck test`: 24/24. Unit tests: extraction 165, shared 15, web 1.
- `pnpm test:integration`: db 19, worker 39, api 31, all passing in one run (`--concurrency=1`).
- `pnpm typecheck:scripts`: clean. `scripts/e2e-live.ts` was not executed.
- Docker: rebuilt and restarted the stack; healthy; `progress` and `retry` (no-op on extracted) answered correctly on the seeded invoice; an invalid correction was rejected with 400 and wrote nothing. I did not call the review endpoint with a valid body on your dev data, so your three seeded documents are still all pending.

## Invoice v2 integration test (real fixture PDFs, scripted fake provider)

`apps/worker/test/versions.itest.ts`. The real parser reads `invoice-001.pdf` and `invoice-001.v2.pdf`; the fake provider returns scripted answers whose quotes are real lines of the parsed text (so all four validation checks genuinely run). It covers:

- v1 reviewed (approve three fields, correct the vendor name, approve the due date with a note, correct the total) then v2: exactly **3 carried over** (`invoice_number`, `issue_date`, `vendor_name`) and **2 pending** (`due_date`, `total_amount`); progress `{2,0,0,3,5}`.
- A **corrected value carried over**: `vendor_name` keeps `action: corrected`, `correctedValue`, note and `carriedFrom: 1`; its effective value is the correction.
- **Changed values show previous value and review**: `due_date` previous `2025-10-14` with the approved review and note; `total_amount` previous `5230.29` with the correction `5230.30`.
- Every v2 value has `previous_value_id` into v1; the three carried reviews point at the three v1 reviews; 8 reviews in total.
- **v1 still readable after v2** with its own text (no "REVISED", old dates), identical values and reviews, and stored offsets that slice each version's own text to the stored evidence.
- **Quote variance**, four combinations for `issue_date` (label/label, bare/label, label/bare, bare/bare), including the repeated `2025-09-14` in v2 (it occurs twice there): all carry.
- An old quote that no longer occurs (v1 quote spanned the changed due-date line) goes back to pending with the previous value and review shown.
- A review whose reviewer correction equals the new extraction does not carry (original values differ).
- **Gaps never carry**: old gap with a corrected review and a new real value: pending, previous shows the gap and its review; old real value and a new gap: pending gap with previous value and review; zero carried reviews.
- Base selection: skips a failed v2 and carries from v1 into v3; chains through consecutive versions (v3 carries what v2 carried; `carriedFrom: 2`); no base and no previous when the earlier version never extracted.
- Running v2 twice creates no duplicate values or reviews.

API integration tests (31 total, 17 new): approve, correct (value required, note optional), gap correction and approval, append-only latest-wins, 409 `VERSION_NOT_CURRENT` with v1 still readable, 400/404 handling; progress arithmetic including carried-over and a fresh review superseding it; retry for failed, extracted, queued, extracting, racing and unknown.

## `scripts/e2e-live.ts` (extended, not run)

After the three v1 documents it extracts invoice v2 with the real provider, treats every v1 value as approved, runs the pure planner against the v2 text, prints the table, the carried and pending field lists, and asserts exactly `invoice_number, issue_date, vendor_name` carried and `due_date, total_amount` pending, plus `due_date = 2025-11-13` and `total_amount = 6126.45` (tolerant). It also prints quote lengths (item 3). It uses the same code as the worker (parser, `buildValues`, `planCarryOver`) but no database.

## Decisions I made that you may want to change

1. **Approving a gap is allowed** and means "confirmed missing" (status approved, effective value null). Without it a genuinely absent field (for example `median_household_income`) could only be resolved by inventing a value. The spec's wording ("works for gaps too (supplies a value ...)") reads as correct-only; say if you want approve to be rejected on gaps.
2. **`previous_value_id` is set for every new value whose field exists in the base version, gaps included**, so a changed or newly missing field can show the old value and review. The spec's carry-over bullet mentions non-gap values, the schema note says "every value that has a base".
3. **`carriedFrom` is the immediate source version**: when v3 carries what v2 had carried from v1, the UI will say "carried over from v2". Walking back to the origin review is possible later.
4. **Manual retry keeps `last_error`** (until the next success clears it). The boot requeue for a now-configured key clears it, because that error is no longer true.
5. Review `note` is capped at 2000 characters; `:id` of a value must be a UUID (400 otherwise); JSON bodies are limited to 100 kb.
6. A review of a value from an older version is rejected even if it is the only copy of that field; the UI must send the reviewer to the current version.
7. Default LLM base URL is Google's OpenAI-compatible endpoint everywhere (config, Compose, `.env.example`, `e2e-live`), which contradicts AGENTS.md section 3 (OpenRouter). AGENTS.md was not edited.

## Not tested (honest gaps)

- A review racing a new-version upload (the code locks the document row; no concurrency test).
- The tightened prompt against the real model (quote lengths, gap rate): needs your `pnpm e2e:live`.
- A real FLUSHALL or `docker compose restart` mid-run against the full stack (`chaos.sh`, Phase 5).
- Progress SQL performance at scale (one query per request, indexed by version; no load test).

## README notes collected so far (for Phase 5)

- Live-call note: a configured key makes `docker compose up` extract the seeded documents at boot.
- Retry latency: backoff is rounded up to the next reconcile tick (accepted).
- Boot sweep assumes a single worker (multi-worker needs lease-aware sweep).
- Gaps are pending and correctable without evidence; a gap can also be approved as "confirmed missing".
- Reviews are append-only; a correction lives beside the extracted value, which is never changed.
- Carry-over copies reviews and keeps a pointer back; "unchanged evidence" is the section 8 definition and compares original extracted values.
- Prisma 6.19.3, BullMQ 5, `@lomi/shared/queue` subpath, multer: choices approved in Phase 1.

## Dependencies

None added in Phase 3. No fixture changes. No `.env` read.

## For Phase 4 (UI)

All endpoints the UI needs exist: list, detail (`?version=`), review, progress, retry, upload and version upload. Notes: quotes can still be wide until the prompt change is measured; the first occurrence rule means highlight offsets come from the stored `evidenceStart/End`, which are exact; `GET /documents/:id` returns `text: null` until extraction; the API has no CORS (the nginx proxy in Phase 4/5 serves it same-origin and must strip `/api`).
