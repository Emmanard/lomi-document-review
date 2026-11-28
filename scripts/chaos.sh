#!/usr/bin/env bash
# TEST TOOLING ONLY. Chaos check for the extraction pipeline.
#
#   scripts/chaos.sh                 # fresh stack in its own compose project (default: lomi-chaos)
#   CHAOS_KEEP=1 scripts/chaos.sh    # leave the stack up afterwards
#
# What it proves (against real Postgres, real Redis, real containers):
#   A. kill the worker container mid-extraction, restart it: the document ends extracted, once
#   B. real `redis-cli FLUSHALL` while a run is queued/extracting, then restart the whole stack:
#      no value, review or job outcome is lost and nothing is stuck
#   C. FLUSHALL while the worker keeps running, with a second run queued behind the first:
#      the lost message is replaced by the reconciler
#   D. `docker compose restart` mid-extraction: ends extracted (or visibly failed and retryable)
#
# The LLM is scripts/mock-llm.mjs on the host; the stack reaches it only through LLM_BASE_URL.
# It runs in its own compose project with a fresh volume, so a stack you use is never touched,
# but the published ports (3000, 5432, 6379) must be free: stop other stacks first.
set -euo pipefail
cd "$(dirname "$0")/.."

PROJECT="${CHAOS_PROJECT:-lomi-chaos}"
MOCK_PORT="${MOCK_LLM_PORT:-4010}"
API="http://localhost:3000"
DC=(docker compose -p "$PROJECT")
LIB=(node scripts/chaos-lib.mjs)
export CHAOS_API="$API" CHAOS_MOCK="http://localhost:${MOCK_PORT}"

# Point the stack at the mock provider. A real key in your environment is overridden here.
export LLM_BASE_URL="http://host.docker.internal:${MOCK_PORT}/v1"
export LLM_API_KEY="mock-key"
export LLM_MODEL="mock-model"
export RECONCILE_SECONDS="${RECONCILE_SECONDS:-3}"
export LOG_LEVEL="info"

MOCK_PID=""
TMP="$(mktemp -d)"
STEP=0

say() { printf '\n[chaos %s] %s\n' "$(date +%H:%M:%S)" "$*"; }
ok() { printf '  ok: %s\n' "$*"; }
fail() {
  printf '\nFAILED: %s\n' "$*" >&2
  echo "---- worker log (tail) ----" >&2
  "${DC[@]}" logs --tail 40 worker 2>&1 | cut -c1-240 >&2 || true
  echo "---- documents ----" >&2
  "${LIB[@]}" summary >&2 || true
  exit 1
}
cleanup() {
  if [ -n "$MOCK_PID" ]; then kill "$MOCK_PID" 2>/dev/null || true; wait "$MOCK_PID" 2>/dev/null || true; fi
  if [ "${CHAOS_KEEP:-0}" != "1" ]; then "${DC[@]}" down -v >/dev/null 2>&1 || true; fi
  rm -rf "$TMP"
}
trap cleanup EXIT

# wait_for "description" timeout_seconds command...   (command succeeds when the condition holds)
wait_for() {
  local what="$1" timeout="$2"; shift 2
  local end=$(( $(date +%s) + timeout ))
  until "$@" >/dev/null 2>&1; do
    [ "$(date +%s)" -gt "$end" ] && fail "timed out after ${timeout}s waiting for: ${what}"
    sleep 1
  done
}

mock() { curl -sf -X POST "http://localhost:${MOCK_PORT}/__control" -d "$1" >/dev/null; }
api_up() { curl -sf "${API}/healthz" >/dev/null; }
status_is() { [ "$("${LIB[@]}" status "$1")" = "$2" ]; }
status_in() { local s; s="$("${LIB[@]}" status "$1")"; [ "$s" = "queued" ] || [ "$s" = "extracting" ]; }
inflight() { [ "$("${LIB[@]}" mock-inflight)" -ge 1 ]; }
nothing_unsettled() { [ -z "$("${LIB[@]}" unsettled)" ]; }
all_extracted() { [ "$("${LIB[@]}" list-ids | while read -r i; do "${LIB[@]}" status "$i"; done | grep -vc '^extracted$' || true)" = "0" ]; }

upload() { # title -> prints the new document id
  curl -sf -F "type=invoice" -F "title=$1" -F "file=@fixtures/documents/invoice-001.pdf;type=application/pdf" "${API}/documents" \
    | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).documentId))'
}

assert_snapshot_unchanged() { # file with ids, snapshot file taken before
  # shellcheck disable=SC2046
  "${LIB[@]}" snapshot $(cat "$1") > "$TMP/after.txt"
  if ! diff -u "$2" "$TMP/after.txt" >&2; then fail "values or reviews changed or were lost"; fi
  ok "no extracted value or review was lost or changed ($(wc -l < "$2" | tr -d ' ') values compared)"
}
take_snapshot() { # -> $TMP/ids.txt and $TMP/before.txt
  "${LIB[@]}" list-ids | while read -r i; do status_is "$i" extracted && echo "$i"; done > "$TMP/ids.txt" || true
  # shellcheck disable=SC2046
  "${LIB[@]}" snapshot $(cat "$TMP/ids.txt") > "$TMP/before.txt"
}

# ---- preflight --------------------------------------------------------------------------
command -v docker >/dev/null || { echo "docker is required" >&2; exit 2; }
command -v node >/dev/null || { echo "node is required" >&2; exit 2; }
command -v curl >/dev/null || { echo "curl is required" >&2; exit 2; }
docker info >/dev/null 2>&1 || { echo "the docker daemon is not reachable" >&2; exit 2; }
if command -v lsof >/dev/null && lsof -nP -iTCP:3000 -iTCP:5432 -iTCP:6379 -sTCP:LISTEN >/dev/null 2>&1; then
  if ! docker compose -p "$PROJECT" ps -q 2>/dev/null | grep -q .; then
    echo "ports 3000, 5432 or 6379 are busy: stop the other stack first (docker compose stop)" >&2
    exit 2
  fi
fi

say "start the mock LLM on :${MOCK_PORT} (test tooling)"
MOCK_LLM_PORT="$MOCK_PORT" node scripts/mock-llm.mjs >"$TMP/mock.log" 2>&1 &
MOCK_PID=$!
wait_for "mock LLM" 15 curl -sf "http://localhost:${MOCK_PORT}/healthz"

say "fresh stack (project ${PROJECT}): down -v, then up"
"${DC[@]}" down -v >/dev/null 2>&1 || true
"${DC[@]}" up -d --build postgres redis migrate api worker >/dev/null 2>&1 || fail "docker compose up failed"
wait_for "api health" 180 api_up
wait_for "the three seeded documents to extract" 180 all_extracted
[ "$("${LIB[@]}" list-ids | wc -l | tr -d ' ')" = "3" ] || fail "expected 3 seeded documents"
ok "stack is up, 3 seeded documents extracted through the mock provider"

# ---- A: kill the worker mid-extraction ---------------------------------------------------
say "A. kill the worker container mid-extraction"
mock '{"delayMs":10000}'
DOC_A="$(upload chaos-A)"
wait_for "a provider call in flight" 60 inflight
"${DC[@]}" kill worker >/dev/null
[ "$("${LIB[@]}" status "$DOC_A")" = "extracting" ] || fail "document ${DOC_A} is not visibly extracting after the kill"
ok "worker killed; ${DOC_A} is visibly extracting (not lost, not failed)"
"${DC[@]}" up -d worker >/dev/null 2>&1
wait_for "${DOC_A} to be recovered and extracted" 150 status_is "$DOC_A" extracted
read -r TOTAL DISTINCT <<<"$("${LIB[@]}" value-count "$DOC_A")"
[ "$TOTAL" = "5" ] && [ "$DISTINCT" = "5" ] || fail "expected 5 distinct values, got total=${TOTAL} distinct=${DISTINCT}"
ok "$("${LIB[@]}" detail "$DOC_A") (5 values, no duplicates)"

# ---- B: FLUSHALL, then restart the stack -----------------------------------------------------
say "B. real FLUSHALL while a run is queued/extracting, then restart the whole stack"
"${LIB[@]}" approve-first "$DOC_A" >/dev/null
take_snapshot
DOC_B="$(upload chaos-B)"
wait_for "${DOC_B} to be queued or extracting" 30 status_in "$DOC_B"
REPLY="$("${DC[@]}" exec -T redis redis-cli FLUSHALL | tr -d '\r\n')"
[ "$REPLY" = "OK" ] || fail "redis-cli FLUSHALL replied '${REPLY}'"
ok "redis-cli FLUSHALL replied OK while ${DOC_B} was $("${LIB[@]}" status "$DOC_B")"
"${DC[@]}" restart >/dev/null 2>&1
wait_for "api health after restart" 120 api_up
wait_for "no document stuck (${DOC_B} included)" 240 nothing_unsettled
status_is "$DOC_B" extracted || fail "${DOC_B} did not end extracted: $("${LIB[@]}" detail "$DOC_B")"
ok "${DOC_B}: $("${LIB[@]}" detail "$DOC_B")"
assert_snapshot_unchanged "$TMP/ids.txt" "$TMP/before.txt"

# ---- C: FLUSHALL while the worker keeps running --------------------------------------------------
say "C. FLUSHALL with the worker still running (one run extracting, one queued behind it)"
take_snapshot
mock '{"delayMs":10000}'
DOC_C="$(upload chaos-C1)"
DOC_C2="$(upload chaos-C2)"
wait_for "${DOC_C} to be extracting" 30 status_is "$DOC_C" extracting
status_is "$DOC_C2" queued || fail "${DOC_C2} should be queued behind ${DOC_C}"
"${DC[@]}" exec -T redis redis-cli FLUSHALL >/dev/null
ok "FLUSHALL while ${DOC_C} is extracting and ${DOC_C2} is queued (its message is gone)"
wait_for "${DOC_C} to end extracted" 240 status_is "$DOC_C" extracted
wait_for "${DOC_C2} to be re-enqueued by the reconciler and extracted" 240 status_is "$DOC_C2" extracted
ok "${DOC_C}: $("${LIB[@]}" detail "$DOC_C"); ${DOC_C2}: $("${LIB[@]}" detail "$DOC_C2")"
assert_snapshot_unchanged "$TMP/ids.txt" "$TMP/before.txt"

# ---- D: docker compose restart mid-extraction -------------------------------------------------------
say "D. docker compose restart while a call is in flight"
DOC_D="$(upload chaos-D)"
wait_for "a provider call in flight" 60 inflight
"${DC[@]}" restart >/dev/null 2>&1
wait_for "api health after restart" 120 api_up
wait_for "no document stuck" 240 nothing_unsettled
if status_is "$DOC_D" extracted; then
  ok "${DOC_D} ended extracted: $("${LIB[@]}" detail "$DOC_D")"
else
  [ "$("${LIB[@]}" status "$DOC_D")" = "failed" ] || fail "${DOC_D} is neither extracted nor failed"
  ok "${DOC_D} ended visibly failed and retryable; retrying"
  [ "$("${LIB[@]}" retry "$DOC_D")" = "200" ] || fail "retry was refused"
  wait_for "${DOC_D} to extract after retry" 150 status_is "$DOC_D" extracted
fi

say "final state"
"${LIB[@]}" summary
nothing_unsettled || fail "a document is stuck"
printf '\nCHAOS PASSED\n'
