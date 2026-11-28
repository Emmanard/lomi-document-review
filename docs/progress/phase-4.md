# Phase 4 report: review UI

Status: UI built and checked in a browser against a mock API; the Docker part of the gate is NOT done (see "Blocked: Docker"). Not committed. Phase 5 not started.
Run by Emmanuel Omunizua for the Lomi Labs take-home; design decisions are his, the agent is the implementation tool.

## Blocked: Docker (needs you)

The final gate step, `docker compose down -v && docker compose up` with the UI serving the three seeded documents, could not be completed. Partway through, Docker Desktop's VM went read-only: every build, volume or container creation now fails with `read-only file system` (for example `write .../io.containerd.metadata.v1.bolt/meta.db: read-only file system`). The host disk is nearly full (`df /` shows about 890 MiB free; Docker Desktop's data folder is about 20 GB, with about 6.6 GB of reclaimable build cache and 3.7 GB of reclaimable images). I did not delete anything of yours to fix it.

What happened in order: `docker compose down -v` succeeded (so the old dev Postgres volume is gone, including the extracted values from the earlier live run), then the first `up --build` failed while extracting a layer. The `web` image itself did build earlier in the same session (76 MB image `lomi-document-review-web`), but I could not start it or run `nginx -t` in it.

To finish, from your terminal:

```bash
# 1. free some host disk space (empty Trash, remove old downloads, etc.), then restart Docker Desktop
# 2. optionally reclaim Docker space (this also removes build cache of other projects):
docker builder prune
# 3. the gate:
docker compose down -v && docker compose up -d --build
```

Expected: postgres, redis, migrate (exits 0), api, worker, web all up; UI at http://localhost:8080. With a key in your environment the worker extracts the three seeded documents at boot (a few live calls); without one they show Failed with the missing-key message and a Retry button.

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

- `pnpm turbo run build lint typecheck test`: 24/24 tasks. Unit tests: web 23, extraction 165, shared 15.
- `pnpm typecheck:scripts`: clean.
- The backend integration tests were not re-run in this phase (Postgres and Redis are not available while Docker is down); Phase 4 changed no backend code.
- Docker: not completed (above).

## What I did verify, and how

I ran the Vite dev server against a throwaway mock API (a few dozen lines in the session scratchpad, not in the repo; both processes are stopped) and used the in-app browser:

- The list sorted failed first, then pending-review documents, with the attention headline and the upload form.
- The invoice v2 detail: banner "2 values need review"; `due_date` and `total_amount` pending with "Previous: ... (approved, v1)" and "(corrected to 5230.30, v1)"; three carried-over cards ("Carried over from v1"), the corrected vendor name shown by its corrected value.
- Clicking a card highlighted its quote in the text panel; Correct opened the form; saving an empty value showed "A value is required to correct."
- Upload new version while blocked showed the API's 409 message.
- The failed document showed the failure banner and Retry; after Retry the banner moved to "Extracting (attempt 1)" and then to "1 value needs review" on its own through polling.

Not verified in a browser: the real API (Docker was unavailable), file selection through a native file dialog (triggered through script instead), mobile widths, and the Confirm missing and Enter value flows on real gap data (covered by the same code path as Approve and Correct).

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
