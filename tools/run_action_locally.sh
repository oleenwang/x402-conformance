#!/usr/bin/env bash
# Exercise the action.yml composite steps locally, exactly as the runner would.
# Verifies: input validation, exit-code propagation, GITHUB_OUTPUT contents,
# GITHUB_STEP_SUMMARY contents, SARIF file creation.
set -uo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

ENDPOINT="${1:-https://47.85.56.25.sslip.io/v1/text/extract}"
FAIL_ON="${2:-critical}"

export GITHUB_ACTION_PATH="$REPO"
export GITHUB_OUTPUT="$WORK/output.txt"
export GITHUB_STEP_SUMMARY="$WORK/summary.md"
: > "$GITHUB_OUTPUT"
: > "$GITHUB_STEP_SUMMARY"

echo "### step 1: validate inputs"
X402_METHOD=auto X402_FAIL_ON="$FAIL_ON" bash -c '
  set -euo pipefail
  case "$X402_METHOD" in
    auto|GET|POST|PUT|HEAD) ;;
    *) echo "::error::method must be one of: auto, GET, POST, PUT, HEAD"; exit 2 ;;
  esac
  case "$X402_FAIL_ON" in
    critical|medium|any) ;;
    *) echo "::error::fail-on must be one of: critical, medium, any"; exit 2 ;;
  esac
  echo "inputs ok"
'

echo "### step 2: run checks"
X402_ENDPOINT="$ENDPOINT" X402_METHOD=auto X402_FAIL_ON="$FAIL_ON" \
X402_SARIF="$WORK/x402-conformance.sarif" X402_COMMENT=true \
X402_RESULT="$WORK/result.json" bash -c '
  set -uo pipefail
  args=(
    "$X402_ENDPOINT"
    --method "$X402_METHOD"
    --fail-on "$X402_FAIL_ON"
    --sarif "$X402_SARIF"
    --json "$X402_RESULT"
  )
  if [ "$X402_COMMENT" = "true" ]; then
    args+=(--summary-file "$GITHUB_STEP_SUMMARY")
  fi
  python3 "$GITHUB_ACTION_PATH/x402check.py" "${args[@]}"
  rc=$?
  python3 - "$X402_RESULT" >> "$GITHUB_OUTPUT" <<PY
import json, sys
try:
    with open(sys.argv[1], encoding="utf-8") as fh:
        r = json.load(fh)
except Exception:
    print("grade=unknown")
    print("passed=0")
    print("total=0")
    print("failed_checks=")
    print("severity=error")
    raise SystemExit(0)

def esc(v):
    return str(v).replace("\n", " ").replace("%", "%25").replace("\r", "%0D")

failed = r.get("failed") or []
print("grade=" + esc(r.get("grade", "unknown")))
print("passed=" + esc(r.get("passed", 0)))
print("total=" + esc(r.get("total", 0)))
print("failed_checks=" + esc(",".join(failed)))
print("severity=" + esc(r.get("severity", "error")))
PY
  exit "$rc"
'
RC=$?
echo "action exit code: $RC"

echo "### GITHUB_OUTPUT"
cat "$GITHUB_OUTPUT"
echo "### SARIF"
test -s "$WORK/x402-conformance.sarif" && echo "sarif written: $(wc -c < "$WORK/x402-conformance.sarif") bytes" || echo "SARIF MISSING"
echo "### GITHUB_STEP_SUMMARY (first 12 lines)"
head -12 "$GITHUB_STEP_SUMMARY"
exit $RC
