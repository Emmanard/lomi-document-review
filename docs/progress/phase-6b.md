# Phase 6B: regression check and provider portability

Status: done, not committed.

## Regression check (real stack, `scripts/mock-llm.mjs` with scripted 503s)

On a throwaway compose project (key set to the mock, `MAX_ATTEMPTS=2`), driven in the browser:

- (a) A blocked upload while the version was queued/extracting showed the message; when the run went to failed the message disappeared. A DOM observer recorded 0 moments with the blocked message beside a non-extracting banner.
- (b) Retry queued the run, it extracted (attempt 3) and the message never returned. A second Retry on a failed v2 showed the in-progress state without the message.
- (c) 415 (not a PDF) and 413 (too large, "The limit is 10 MB." read from the API's message) still show the correct plain messages with Technical details.

The throwaway project, its volume and images were removed and the main stack restarted with its data intact.

## Provider portability (`packages/extraction`)

The adapter now copes with providers that support, ignore or reject `response_format`:

- **Tolerant JSON extraction** (`extractJson`): the whole text, a fenced block anywhere, or the first balanced object inside prose (reasoning tags stripped, braces inside strings handled, an object with a `fields` array preferred). It is only a candidate: zod still validates it, and invalid or wrongly shaped JSON is still a transient error. Content delivered as a parsed object is also accepted.
- **Response-format ladder**: `json_schema` -> `json_object` -> `plain` (no `response_format`; the prompt asks for a bare JSON object). The step down happens on a 400/422 that names the format, is remembered per provider instance, and combines with the existing temperature retry. After the last rung an error is permanent (no loop).
- **Refusals**: a `refusal` field or a `content_filter` finish is a permanent error with a clear message ("The model declined to process this document: ..."); empty or whitespace content, no choices, truncation and a 200 carrying an error object are transient. The web app maps the refusal to plain copy.
- **Evidence validation stays mandatory**: the adapter only returns raw model fields; the worker always runs the four-check pipeline. New tests drive a fabricated quote through each mode (schema, JSON mode, plain with prose and a fence) and assert it becomes a gap.

New tests: `packages/extraction/src/portability.test.ts` (29 tests, mocked response shapes) plus one case in the web message tests. Extraction unit tests 165 -> 194, web 77 -> 80.

README "Other providers" now says what was tested live (Google only), gives Google and OpenRouter examples with the three variables, and says OpenRouter, OpenAI and other OpenAI-compatible endpoints should work but were not tested live.
