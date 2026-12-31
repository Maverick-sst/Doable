#!/usr/bin/env bash
# Runs one drill with its own mock provider and worker, then stops both.
# Needs a disposable, migrated Postgres (DATABASE_URL) and Temporal.
#
#   scripts/run-drill.sh verify-resume MOCK_FAIL_NODE=PLANNER MOCK_FAIL_TIMES=3
#
# NO_WORKER=1 for a drill that starts workers itself. WITH_APP=1 also serves the
# production build (run `bun run build` first).
set -uo pipefail
cd "$(dirname "$0")/.."
drill=$1
shift
for pair in "$@"; do export "${pair?}"; done

# Only the mock answers: a fallback in .env must not reach a paid model.
export MODEL_FALLBACKS="" MODEL_ROUTING_REASONING="" MODEL_ROUTING_PLANNING=""
export MODEL_ROUTING_IMPLEMENTATION="" MODEL_LOCAL_ONLY=true
export MODEL_PROVIDER=ollama MODEL=mock MOCK_PORT="${MOCK_PORT:-11439}"
export OLLAMA_BASE_URL="http://127.0.0.1:$MOCK_PORT"
export TEMPORAL_TASK_QUEUE="drill-$drill-$$"
logs=$(mktemp -d)
pids=()
trap 'kill "${pids[@]}" 2>/dev/null; wait 2>/dev/null; rm -rf "$logs"' EXIT

wait_for() {
  for _ in $(seq 240); do
    grep -q "$1" "$2" && return 0
    sleep 0.25
  done
  echo "Timed out waiting for: $1"
  cat "$2"
  exit 1
}

bun scripts/mock-provider.ts >"$logs/mock" 2>&1 &
pids+=($!)
wait_for "listening" "$logs/mock"
if [ -z "${NO_WORKER:-}" ]; then
  scripts/worker.sh >"$logs/worker" 2>&1 &
  pids+=($!)
  wait_for "polling queue" "$logs/worker"
fi

if [ -n "${WITH_APP:-}" ]; then
  export NEXT_PUBLIC_APP_URL="${NEXT_PUBLIC_APP_URL:-http://127.0.0.1:3199}"
  node node_modules/next/dist/bin/next start --hostname 127.0.0.1 \
    -p "${NEXT_PUBLIC_APP_URL##*:}" >"$logs/app" 2>&1 &
  pids+=($!)
  wait_for "Ready in" "$logs/app"
fi

started=$SECONDS
timeout "${DRILL_TIMEOUT:-400}" bun "scripts/$drill.ts" >"$logs/drill" 2>&1
code=$?
tail -n 25 "$logs/drill"
echo "[$drill] exit=$code $((SECONDS - started))s"
if [ $code -ne 0 ] && [ -f "$logs/worker" ]; then
  echo "--- worker"
  tail -n 60 "$logs/worker"
fi
exit $code
