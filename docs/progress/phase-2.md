# Phase 2 report: real extraction

Status: complete, not committed. Phase 3 not started. `pnpm e2e:live` was NOT run (see "Unplanned live calls" below for the one place a real provider was reached).
Run by Emmanuel Omunizua for the Lomi Labs take-home; design decisions are his, the agent is the implementation tool.

## What was built

- **PDF parsing** (`packages/extraction/src/parse-pdf.ts`): `unpdf` 2.2.3 only; `pdfjs-dist` was not needed. Input is copied before parsing (pdf.js can detach buffers), line endings are normalized to `\n`, any parse failure or an empty result is a `PermanentError` (the run fails immediately). All four fixtures parse, are byte-identical across repeated parses, and parse inside the Docker image.
- **Prompt** (`prompt.ts`): system message with the rules from AGENTS.md section 7 (extract only from text, label-inclusive verbatim evidence, `raw_value` a substring of `evidence`, nulls plus a reason when absent, never guess, pick the exact-named figure e.g. total not subtotal, normalized formats per type). User message lists field names and types and wraps the text in `<document>` tags. Examples in the prompt are neutral, not fixture values. Stored in `llm_calls.prompt` as `[system] ... [user] ...`.
- **Provider** (`openai-provider.ts`, `factory.ts`): OpenAI-compatible chat completions over `fetch` (no SDK), temperature 0. First request uses `response_format: json_schema` (strict, with a field-name enum); on HTTP 400/422 whose body mentions the format, it falls back to `json_object` and remembers that for the process (provider instances are cached per settings). Output is always validated with zod (`response.ts`); a markdown fence is stripped; omitted null keys are accepted.
- **Error classification**: 401/403 and other 4xx are permanent; 408/429/5xx, network errors, non-JSON bodies, 200-with-error bodies, empty content, `finish_reason=length`, invalid JSON and schema mismatches are transient. Aborts (timeout, lost ownership) are rethrown and classified by the runner from its signals. Prompt and raw HTTP body ride on the error so `llm_calls` records them on failure too. Missing key, missing model and a non-http(s) base URL are `ConfigurationError` (permanent).
- **Validation** (`evidence.ts`, `validate.ts`, `normalizers.ts`, `text.ts`): the four checks in order, each failure a gap with the specific reason from the spec ("Evidence not found verbatim in document text.", "Value not supported by its evidence quote.", "Value could not be verified."). Evidence matching collapses whitespace on both sides, keeps case and punctuation, and maps offsets back to the ORIGINAL text through an index map. The stored `evidence` is the verbatim slice of the original text (so `text.slice(start, end) === evidence`), `value` is the locally computed normalization. Unknown fields dropped, duplicates keep the first, missing fields are gaps ("Not returned by the model."); the worker logs dropped and duplicate fields.
- **Normalizers**: string, date (`YYYY-MM-DD`, `Month D, YYYY`, `D Month YYYY`, plus 3-letter month names and ordinals, with calendar validation), money (string handling only, exactly two decimals, more than two decimals rejected), number, percent.
- **Worker**: real parser and validator wired into `processRun`; placeholder `toValuesToStore` deleted. Boot recovery moved to `apps/worker/src/boot.ts`.
- **Boot requeue (addition 2)**: when `LLM_API_KEY` is set at boot, failed runs of documents' CURRENT versions whose `last_error` starts with the missing-key message are requeued (`attempt_limit = attempt + MAX_ATTEMPTS`, `attempt` stays monotonic, `last_error` cleared), then the reconcile pass enqueues them. Other failures are untouched.
- **Import guard (approval condition)**: the `@lomi/shared` root must never import bullmq or ioredis. Enforced twice: an ESLint `no-restricted-imports` override for `packages/shared/src` (only `queue.ts` is exempt) and a unit test that walks the root entry's import graph and fails on bullmq, ioredis or the queue module (with a self-check that the walker does see them from `queue.ts`).
- **`scripts/e2e-live.ts` (addition 3)** plus `pnpm e2e:live` and `pnpm typecheck:scripts`. It builds the extraction package, parses the three v1 fixtures, calls the real provider, runs the same `buildValues` pipeline as the worker (no DB or Redis), prints FIELD / VALUE / EVIDENCE / GAP REASON per document, and asserts tolerant expected values (numbers by value, strings case/whitespace-insensitive with containment, dates exact) and that `median_household_income` is a gap with a reason. Exit codes: 0 pass, 1 failed checks, 2 no key. Run with Node's built-in TypeScript stripping (Node 22.23 here), so no new dependency. It was typechecked, linted and syntax-checked (`node --check`), never executed.

## Gate results

- `pnpm turbo run build lint typecheck test`: 24/24 tasks. Unit tests: extraction 132, shared 15, web 1.
- `pnpm test:integration`: db 19, api 14, worker 26, all passing. Run repeatedly (about 15 full runs after the last change).
- `pnpm typecheck:scripts` and `eslint scripts`: clean.

## Test coverage added

- Unit, fixtures: all four PDFs parsed and asserted (determinism, no `\r`, buffer reusable, key strings per document, v2 differences and the doubled `2025-09-14`, the wrapped "twenty-four (24)\nmonths", no "household income" in the report); non-PDF bytes fail permanently. Real parsed text is then run through the validation pipeline with correct answers (invoice v1 and v2, lease, report) and with wrong ones (v1 total against v2 text, hallucinated income, case-changed quote).
- Unit, evidence: valid, fabricated, whitespace-collapsed (both directions), case-changed, punctuation-changed, empty, first-occurrence, offsets correct against original text after leading and repeated whitespace.
- Unit, raw value in evidence; every normalizer with accepted and rejected inputs (including leap days, bad months, ordinals, three-decimal money, grouping errors, a >2^53 money value to prove no float path); each validation check in order and the `value IS NULL = gap_reason IS NOT NULL` invariant; response parsing; provider (mocked fetch): request shape, json_schema to json_object fallback and persistence, 400/401/403/408/429/5xx/network/abort/invalid JSON/200-with-error/empty/truncated/array content.
- Integration (real Postgres, Redis; fake provider): heartbeat-loss abort path (addition 1: a heartbeat tick at 50 ms sees the run taken over, aborts the provider call, returns `ownership-lost`, and writes nothing: no values, no `llm_calls`, run row untouched); fabricated evidence stored as a gap while valid fields survive; stored offsets slice the stored parsed text to exactly the stored evidence; prompt and raw response persisted; a real fixture PDF through the real parser with a fake model quoting its text; unparseable PDF fails permanently on attempt 1; boot requeue only with a key, only for the missing-key error, only for current versions, and the requeued run extracts without manual retry.

## Unplanned live calls (please read)

The Compose stack was rebuilt for the Docker smoke check. `docker compose` substituted `LLM_API_KEY`, `LLM_MODEL` and `LLM_BASE_URL` from the environment it runs in (your shell or a project `.env`; I never read or printed any `.env`, and did not look at the values). The worker therefore booted WITH a key, the new boot requeue fired ("requeued runs that failed for a missing API key", 3 runs), and the three seeded documents were extracted by the real provider using model id `gemini-4-hydrogen` (as stored in `llm_calls.model`), at a cost of four calls. This was not the `e2e:live` script and was not planned, but it is the first live evidence:

- invoice: attempt 2 got HTTP 503 ("high demand"), was requeued with backoff by the existing transient path, and attempt 3 succeeded. All five values correct; `vendor_name` quoted as the heading line.
- lease: all five correct, evidence spans are wide (whole clauses), which is fine for validation but makes quote highlighting coarser.
- market report: 5 correct, `median_household_income` is a gap with the model's own reason ("Median household income is not stated in the document..."). `average_rent_1br` normalized from "$1,985" to `1985.00`.
- All offsets are populated; no gaps were produced by validation (only the one legitimate gap).
- Seeded rows now show `extracted`, all values `pending` (5, 5, 6).
- Not observed: which response mode (`json_schema` or `json_object`) the provider used; it is not logged. Worth a debug log line.

If you would rather keep the stack keyless by default, unset the variables before `docker compose up`.

## Findings and notes

1. A worker-suite run once ended with a vitest "Unhandled Rejection" while all 26 tests passed (right after a heavy parallel unit-test run). It did not reproduce in about 15 later runs and the message was not captured. I made the test harness shutdown tolerant (closing BullMQ with errors swallowed, short wait before disconnecting). Treat it as an unexplained, unreproduced flake; if it recurs, capture the stack.
2. `unpdf`'s document proxy has no `destroy()` in its types; nothing is leaked per call that I could detect, but a long-lived worker parsing many PDFs has not been profiled.
3. First-occurrence rule: if a quote occurs twice, offsets point at the first. With label-inclusive quotes this is unambiguous in the fixtures; a bare repeated value could highlight the wrong place (Phase 4 concern, not a correctness problem for validation).
4. `number` normalization tolerates a trailing unit word ("24 months" gives `24`), and dates tolerate abbreviations: slightly broader than the spec's list, chosen to avoid false gaps. Money with more than two decimals is rejected rather than rounded.
5. A partially null model answer (for example evidence present, raw value null) is treated as "not found" with the model's reason or a default.
6. Carry-over, the retry endpoint, review endpoints and progress for reviews remain Phase 3. The `previous_value_id` column is still never set.

## New dependencies

`unpdf` 2.2.3 (spec, extraction); `zod` 4.6.7 added to extraction (it was already in shared/api/worker). Nothing else. No fixture changes.

## Decisions for the human

1. The unplanned live extraction above: acceptable, or should compose default to keyless (e.g. require an explicit opt-in variable)?
2. Add a log line for the response mode and for model/latency per call, or leave logs as they are?
3. Evidence strictness: the model sometimes quotes wide clauses. Keep (simple, validated), or tighten the prompt to prefer the shortest line/sentence containing label and value?
4. The unreproduced worker-suite flake (finding 1): accept, or spend time hunting it before Phase 3?

## How to run the live check yourself

```bash
export LLM_API_KEY=...   # your key
export LLM_MODEL=...     # a current model id from your provider
pnpm e2e:live
```

---

## Update: decisions applied after review (items 1-6)

1. **Compose substitution kept as is.** Live-call note for the README outline (section 1, "Run it"): with a key set in the shell or a project `.env`, `docker compose up` makes the worker call the provider for the three seeded documents at boot (boot requeue of missing-key failures, then normal extraction, about four calls including retries). With no key, they fail visibly and nothing is spent.
2. **Per-call log line** (worker, `llm call`): attempt, model, response mode, HTTP status, latency, outcome, and the error message on failure. It never includes the key, headers, prompt or response body (those stay in `llm_calls`). The provider reports mode and status on success (`meta`) and on error (`details`).
3. **Prompt tightened**: "copy the SHORTEST single line or sentence fragment ... that contains both the field's label and its value", "Never quote a whole clause, sentence group or paragraph", with the verbatim, label and `raw_value`-substring rules unchanged. A unit test (`prompt.test.ts`) asserts those phrases, the unchanged rules, every normalized format, and that no fixture value appears in the prompt. `e2e-live` now prints a LEN column and avg/max quote length per document. Not yet measured against the real model.
4. **Flake hunt**: 30 consecutive runs of the worker integration suite while one CPU-bound `yes` process per core was running (about 20 minutes): 0 unhandled rejections, 0 failed tests. Not reproduced. Added `installProcessErrorLogging` (shared) to the worker and API: unhandled rejections and uncaught exceptions are logged as structured errors with the stack and the process keeps running (restarts remain the orchestrator's job). If the flake returns, the stack will now be in the worker or API log; in the vitest harness it is still printed by vitest.
5. **Temperature**: `temperature: 0` is sent; on HTTP 400/422 whose body mentions "temperature" or "sampling" the call is retried once without it and that is remembered; a format rejection still falls back to JSON mode, and both adaptations can happen in one call (tests cover each and both). `max_tokens` is never sent (tested).
6. **Env docs**: `.env.example` documents Google's OpenAI-compatible endpoint (`https://generativelanguage.googleapis.com/v1beta/openai/`) as the default with OpenRouter as a commented alternative (placeholders only). The same default is now in the config loader, Compose and `e2e-live`. This differs from AGENTS.md section 3, which names OpenRouter; AGENTS.md was not edited.
