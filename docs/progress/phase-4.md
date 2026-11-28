# Phase 4 report: review UI

Status: complete. The full gate passed on a clean Docker stack and the checklist was walked against the real stack (results below). Not committed. Phase 5 not started.
Run by Emmanuel Omunizua for the Lomi Labs take-home; design decisions are his, the agent is the implementation tool.

## Docker gate: now complete

Earlier in the phase Docker Desktop's VM went read-only because the host disk was nearly full. After you freed space and restarted Docker, I ran the gate on a clean stack:

- `docker compose down -v && docker compose up -d --build`: postgres, redis, migrate (exit 0, seeded 3 documents), api, worker and web all up; api, postgres, redis and web report healthy.
- http://localhost:8080 serves the UI (index 200, SPA fallback 200); `/api/...` is proxied with the prefix stripped (`/api/healthz` and `/api/documents` answer through nginx).
- The list shows the three seeded documents. With your key in the environment the worker extracted them at boot. The provider was overloaded (HTTP 503 "high demand", and one 45 s timeout), so the invoice and lease each needed three attempts before extracting; the market report extracted on the first attempt (6 values, 1 gap). The per-call log line shows `mode: json_schema` and the HTTP status for every call, so the provider accepts structured outputs.
- `pnpm test:integration` against this stack's Postgres and Redis: db 19, worker 39, api 31, all passing (`--concurrency=1`).

## What was built

- **Stack**: React 19.3.1, Vite 8.4.0, `@vitejs/plugin-react` 6.3.0, Tailwind 4.3.5 with `@tailwindcss/vite`, TypeScript. No router, no state library, no component library. Added only those plus `@types/react` and `@types/react-dom`; `@lomi/shared` is a workspace dependency used for TYPES only (the built bundle contains no server code; I checked for bullmq, ioredis and `node:fs`).
- **Hash routing** without a library: `#/` is the list, `#/doc/<id>` is the detail.
- **Document list**: title, type, current version, status chip, progress text ("2 pending, 1 approved, 0 corrected, 3 carried over"), last error, a coloured left bar (red failed, amber needs review, blue in progress, green done) and a headline "N of M documents need your attention". Order: failed, then pending review, then in progress, then done. Upload form (type, optional title, PDF) that opens the new document on success.
- **Detail view**: header with status chip and a version selector (older versions are read-only, with a notice and a link back to the current one); a banner that answers "what do I do": "N values need review" (amber), the failure message with a **Retry** button (red), "Extracting (attempt n)" / "Waiting to be extracted" with the last error of a retrying run (blue), or "All values reviewed" (green); an **Upload new version** button that shows the API's 409 message inline.
- **Value cards**, sorted pending, then gaps, then carried over, then reviewed: field, status badge (Pending, Gap, Approved, Confirmed missing, Corrected, Carried over), value (the corrected value if corrected, with the extracted value underneath), the source quote beside it, Approve and Correct (value required, note optional). Gaps show their reason in a prominent orange box with **Enter value** and **Confirm missing**. Changed values show "Previous: 2025-10-14 (approved, v1)" or "(corrected to X, v1)"; carried values show "Carried over from v1".
- **Text panel** for the viewed version: clicking a card highlights its quote using the stored offsets (verified against the stored evidence), falls back to a string search, and does nothing visible if neither finds it (a small note says the quote could not be located).
- **Polling**: a plain fetch hook; refetches every 2 seconds only while some run in the list, or any version of the open document, is queued or extracting; otherwise it stops. A failed refresh retries quietly after 4 seconds.
- **nginx and Docker**: new `web` target in the root Dockerfile (nginx serving the Vite build), `apps/web/nginx.conf` (SPA fallback; `/api/` proxied to `http://api:3000/` so the prefix is stripped; 11 MB body limit), and a compose `web` service on host port **8080** (depends on a healthy api, healthcheck, `restart: unless-stopped`). The Vite dev server proxies `/api` the same way (`API_PROXY_TARGET`, default `http://localhost:3000`).
- **Pure helpers** (`apps/web/src/lib`): sorting, labels, progress text, banner logic, previous/carried text, highlight location, polling decisions.

## Other requested changes

- **AGENTS.md** section 3 updated: Google's OpenAI-compatible endpoint is the default `LLM_BASE_URL`, OpenRouter the documented alternative; the adapter paragraph now mentions the JSON-mode fallback and the temperature retry. (Per your answers, `last_error` is kept on manual retry and cleared when a run succeeds: persist already sets it to NULL on success, and the retry test asserts it is kept.)
- **`scripts/e2e-live.ts`** retries transient provider errors (`TransientError`, which covers 5xx, 429 and network errors, plus timeouts) up to 3 attempts in total with 2 s and 5 s backoff, printing each retry. Typechecked and linted; not run.

## Gate results

- `pnpm turbo run build lint typecheck test`: 24/24 tasks (re-run for the web package after the last fix). Unit tests: web 23, extraction 165, shared 15.
- `pnpm typecheck:scripts`: clean.
- `pnpm test:integration`: db 19, worker 39, api 31 (89), all passing.
- Clean `docker compose down -v && docker compose up -d --build`: all services healthy, UI lists the three seeded documents (above).

## Results of the checklist on the real stack

All in the in-app browser at http://localhost:8080 against the real api, worker, Postgres, Redis and provider.

| # | Step | Result |
|---|------|--------|
| 1 | List | Three documents, headline "3 of 3 documents need your attention", each row "N to review" with progress text; sorted with attention first. |
| 2 | Open invoice | Banner "5 values need review"; the text panel shows the invoice text; quotes are short and label-inclusive (for example "Invoice Number: INV-2025-0847"). |
| 3 | Highlight | Clicking the `due_date` card highlighted "Due Date: 2025-10-14" in the text panel. |
| 4 | Approve | `invoice_number` became Approved, the banner dropped to 4, the card moved below the pending ones. |
| 5 | Correct | Empty save gave "A value is required to correct." Saving 5230.30 with a note: badge Corrected, 5230.30 shown big, "Extracted value: 5230.29" and the note underneath, banner 3. |
| 6 | Review all | Approved `issue_date` and `due_date`; corrected `vendor_name` to "Meridian Office Supplies LLC" (note "title case"). Banner turned green: "All values reviewed". |
| 7a | Gap (market report) | `median_household_income` shows the orange "Not found in the document" box with the model's reason ("Median household income is not stated in the document.") and "No source quote". |
| 7b | Confirm missing | Badge "Confirmed missing", value "No value", the gap reason kept; banner count dropped to 5. |
| 7c | Enter value | On the same gap: value 85000.00 with a note; badge Corrected, no source quote, the gap reason still shown. Append-only: the later review wins (the two reviews are separate rows). |
| 8 | Upload v2 | Uploaded the real bytes of `invoice-001.v2.pdf` (1718 bytes) through the page's file input (a native file dialog cannot be driven from here). The page jumped to v2 and showed "Extracting (attempt 1)". The provider returned 503 three times, so v2 ended Failed with the failure banner and a Retry button. |
| 12 | Failure and Retry | Clicked Retry in the UI: the run went back to the queue and extracted on attempt 5 (attempt stays monotonic; the budget became 3 + 3). This was a real failure rather than the staged one in the checklist. |
| 9 | Carry-over | Exactly 3 "Carried over from v1" (`invoice_number`, `issue_date`, `vendor_name`; the vendor shows the corrected name and its note) and 2 Pending: `due_date` "Previous: 2025-10-14 (approved, v1)" and `total_amount` "Previous: 5230.29 (corrected to 5230.30, v1)". Banner "2 values need review". Progress via the API: 2 pending, 3 carried over, total 5. The database holds 10 reviews, 3 of them carried. |
| 10 | Older version | v1 opens read-only with a grey notice and a link to the current version; no Approve or Correct buttons; v1's own text (no "REVISED"); all v1 values and reviews unchanged. |
| 11 | Blocked upload | While v2 was queued or extracting, a second upload showed "The current version is still being extracted; wait for it to finish before uploading another." |
| 13 | Polling stops | With everything extracted, a wrapped `fetch` counted 0 requests in 7 seconds. (While v2 was extracting the page polled and updated by itself.) |
| 14 | Bad files | Through nginx: a non-PDF returned 415 `INVALID_FILE` and a file just over 10 MB returned 413 `FILE_TOO_LARGE` (the API's own message, so nginx's 11 MB limit lets it through). I checked these with curl, not by driving the form in the browser. |

Final state of the stack's data: invoice at v2 extracted (2 pending, 3 carried over), lease v1 extracted (5 pending), market report v1 extracted (5 pending, 1 corrected). It is your reviewed data, so `down -v` will reset it.

## Findings

1. **Bug found and fixed: stale blocked-upload message.** The red 409 text next to "Upload new version" stayed on screen after the document moved on (it was still visible next to "Extraction failed" and next to the carried-over cards). It is now cleared whenever the current version's status changes (`DocumentDetail.tsx`). Verified in the browser against a mock API (upload, 409 shown, Retry clicked, message gone); the web package passes lint, typecheck and its 23 tests, and the web image was rebuilt and restarted on the real stack. I did not re-trigger a second v2-style extraction on the real stack to avoid more live calls and data churn.
2. **The provider is flaky right now.** Out of the first eight extraction calls, five failed with HTTP 503 and one timed out after 45 s. The retry and backoff paths coped, but a real user would see "Waiting to be extracted" and a last error for a while. The per-call log line made this easy to read. If it keeps happening, consider a different model id or the OpenRouter alternative.
3. For the README: retries are visible in the UI (queued with the last error), a failed run shows Retry, and v2 carry-over worked end to end on the real stack.

## Manual click-through checklist (run after `docker compose up`)

Open http://localhost:8080.

1. **List, five-second test.** The page says how many documents need attention. With a key set, the three seeded documents are Extracted with pending values, so each row shows "N to review" in amber; without a key they are Failed (red) with the missing-key message and sit at the top. Rows needing attention are first.
2. **Open the invoice.** Banner reads "5 values need review" (or Extraction failed with Retry if there is no key: click Retry after you add one and restart the worker; the boot requeue also handles it). Version selector shows v1 only. The text panel shows the invoice text.
3. **Source quote and highlight.** Click the `due_date` card: the quote is highlighted in the text panel and scrolled into view.
4. **Approve.** Click Approve on `invoice_number`: the badge becomes Approved, the banner count drops by one, and the card moves below the pending ones.
5. **Correct.** Click Correct on `total_amount`. Try Save with an empty field: you get "A value is required." Enter `5230.30` and a note, save: badge Corrected, the new value shown big with "Extracted value: 5230.29" underneath, and the note shown.
6. **Review everything else** (approve `issue_date`, `due_date`, `vendor_name`). Banner turns green: "All values reviewed". Go back to the list: the invoice is no longer amber and shows "0 pending".
7. **Gap.** Open the market report. `median_household_income` is an orange "Not found in the document" box with the model's reason and no quote. Try Enter value (type a value, save: badge Corrected, no quote) on a copy of this scenario, or click Confirm missing: badge "Confirmed missing" and the value reads "No value".
8. **Upload v2.** On the invoice click Upload new version and choose `fixtures/documents/invoice-001.v2.pdf`. The page jumps to v2: banner "Waiting to be extracted" or "Extracting (attempt 1)", then (without reloading) "2 values need review".
9. **Carry-over.** Three cards read "Carried over from v1" (`invoice_number`, `issue_date`, `vendor_name`); `due_date` and `total_amount` are Pending with "Previous: 2025-10-14 (approved, v1)" and "Previous: 5230.29 (corrected to 5230.30, v1)". The vendor name, if you corrected it, shows your correction.
10. **Older version.** Use the version selector to open v1: a grey notice says it is read-only, there are no Approve or Correct buttons, and the text is v1's own text (no "REVISED").
11. **Blocked upload.** While v2 is still extracting (do this right after step 8), click Upload new version again and choose any PDF: the red message "The current version is still being extracted..." appears next to the button.
12. **Failure and Retry** (optional): `docker compose stop worker`, upload a document, `docker compose start worker` after unsetting the key (`LLM_API_KEY= docker compose up -d worker`), and watch it fail with the configuration message; open it and click Retry after restoring the key.
13. **Polling stops.** With everything extracted, open the browser's network tab: no requests repeat every 2 seconds; they only occur while something is queued or extracting.
14. **Large and wrong files.** Upload a non-PDF: the form shows the API's error. Upload a file over 10 MB: the form shows the size error (nginx allows up to 11 MB so the API's own message appears).

## Decisions and notes

1. **Confirm missing** is the label for approving a gap (status shown "Confirmed missing"); **Enter value** is the label for correcting a gap.
2. Cards stay actionable after review (you can approve a carried-over value explicitly, or correct again); Approve is disabled only when the value is already freshly approved. Reviews are append-only so nothing is lost.
3. Older versions are read-only in the UI; the API enforces this too (409 `VERSION_NOT_CURRENT`).
4. The upload form keeps the document-type list in the web app (a type-level check fails the build if the shared enum gains a type), because importing the shared package's runtime code into the browser bundle would pull in server-only modules.
5. Dependencies added to `apps/web` only: react, react-dom, vite, @vitejs/plugin-react, tailwindcss, @tailwindcss/vite, @types/react, @types/react-dom (all pinned exactly). Nothing else.
6. Port 8080 was free when I checked; change the mapping in `docker-compose.yml` if it clashes.
7. For the README (Phase 5): note that nginx proxies `/api` with the prefix stripped, and that the UI polls every 2 seconds only while something is queued or extracting.

## 4b polish (visual pass, apps/web only)

A visual restyle with no API, polling, review-logic or validation changes. Screenshots (real stack on :8080 unless marked "mock") were taken at 1280 px and 390 px wide.

- **Tokens** (`index.css`, CSS variables through Tailwind's `@theme`): warm off-white page `#F7F6F1`, grey card `#EFEEE9` with white inner panels, charcoal ink `#1B1B1F`, muted text, one blue accent `#3B6FF6` (focus ring, selection) with a darker `#2A55CC` for accent text, black pill primary buttons, muted semantic pills (green approved/carried over, amber pending, blue corrected, red failed, grey neutral). System font stack only; no external fonts, CDN or remote assets. Heading tracking is tighter.
- **List**: "Review queue" eyebrow, "Documents" title, subtitle "N of M need your attention". Each card is one link with a segmented progress bar (zero segments hidden) and one sentence ("2 to review, 3 carried over", or "All reviewed, ..."). The orange left bar is gone. The extraction chip appears only when the document is not extracted (Queued, Extracting with a spinner, Failed plus "Open to retry" and the last error). Counts come from the API's progress buckets.
- **Upload**: dashed dropzone-style card (no drag-and-drop added), labelled type, title and a styled file picker that keeps the real input and shows the chosen file name (long names wrap), black pill Upload, inline error text.
- **Detail**: version selector is now a segmented control (radio group; shows "current" and a status word for versions that are not extracted); older versions get a calm grey read-only notice. A tinted summary card carries the banner message, Retry (black pill) and the same segmented bar with a text legend (derived from the version's own values). Field cards: small muted field label (a real button, so keyboard users can select a field), status pill, large value and secondary "Previous: ..." / "Carried over from vN" text in a white panel, the source quote in a second white panel with the extracted value highlighted, and Approve (black pill) / Correct quiet pills; gaps keep their reason in a prominent amber box with Confirm missing / Enter value.
- **Accessibility**: AA contrast (the check I ran is below), one visible focus ring for everything focusable (also on the file picker), real buttons, a skip link, status always spelled out in words next to any colour, `prefers-reduced-motion` honoured in CSS and for scrolling, long text wraps instead of overflowing.
- **Pure helpers added** (`lib/visual.ts`, 8 new unit tests; existing tests unchanged): segment list, plain sentence, counts from values, quote split around the raw value, field label.

Contrast (WCAG ratios, text needs 4.5, non-text 3): ink on page 15.9, on surface 14.8, on white 17.2; muted on page 6.2, on surface 5.8, on white 6.7; white on the primary pill 17.2; accent text on page 5.9; every pill 6.4 to 7.4; ink on the highlight 13.9; focus ring vs page 4.05 and vs card 3.77.

Two small behaviour-adjacent edits, both for the reduced-motion and mobile requirements: the text panel now scrolls the highlighted quote inside its own box instead of scrolling the whole page (so tapping a card on a phone no longer jumps away from it), and a selected card shows "Highlighted in the document text" plus, on small screens only, a "Jump to text" button.

Checks on the real stack:
- Clicking a field still highlights its evidence in the document text (mouse and keyboard: Tab to the field label, Enter, the panel shows the marked quote); on a phone the selected card says so and "Jump to text" scrolls to the highlighted quote.
- The red 409 message still clears on a status change (checked on the Vite dev server against a mock API: blocked upload shows the message, Retry moves the status, the message disappears; the same code runs in the real bundle).
- Upload errors on the real stack: non-PDF (415 "File content is not a PDF") and over 10 MB (413 "File exceeds the 10 MB limit"), at both widths with a very long file name.
- No horizontal scroll at 390 px (document width equals the viewport on the list and the detail page).
- Failed, retried and extracting states were captured against the mock API, not the real stack, so no junk document was added to your data; the real stack's v2 invoice (2 pending, 3 carried over) is in the real-stack shots.
- Gate: `pnpm turbo run build lint typecheck test` 24/24 (web unit tests 31, was 23); `pnpm test:integration` db 19, worker 39, api 31, unchanged; web image rebuilt and serving on :8080.

Not verified: a screen reader, a real phone, and an OS-level reduced-motion setting (the rule is in the built CSS and the scroll code reads the same media query). The attached Lomi reference image was not visible to me, so the look follows your written direction only.

**4b fix (stale 409):** the blocked-upload message is now derived at render time (shown only while the last attempt was blocked AND the current version is queued or extracting, then dropped for good once the version leaves that state), so it can no longer appear beside "Extraction failed" (a reviewer caught this in the first mobile-06 screenshot); logic in `lib/upload-notice.ts` with 11 unit tests for the four transitions, and re-verified in the browser against the mock API.
