#!/usr/bin/env bash
#
# Open the awesome-list PR that adds this action.
#
# Usage:
#   GH_TOKEN=<pat> ./submit-awesome-list-pr.sh
#
# Target: xpaysh/awesome-x402 — section "Tools & Utilities" -> "Security & Analysis".
# The repository's contribution rules ask for the format
#   `[Resource Name](link) - Description.`
# and the PR title `Add [Resource Name]`.
#
# The token needs `public_repo` scope only.

set -euo pipefail

UPSTREAM="xpaysh/awesome-x402"
TITLE="Add x402 v2 Conformance Audit"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC2016  # literal markdown, backticks must not expand
ENTRY='- [x402 v2 Conformance Audit](https://github.com/oleenwang/x402-conformance) - GitHub Action that runs 14 conformance checks on the 402 challenge of an x402 v2 endpoint, covering the EIP-712 signing domain per accept, atomic pricing, CAIP-2 network ids and body-vs-header agreement. Pure Node.js with SARIF output for Code Scanning and a standalone CLI.'

WORKDIR="$(mktemp -d)"
trap 'rm -rf "${WORKDIR}"' EXIT

if [[ -z "${GH_TOKEN:-}" ]]; then
  echo "error: GH_TOKEN is not set" >&2
  echo "usage: GH_TOKEN=<pat> ./submit-awesome-list-pr.sh" >&2
  exit 2
fi

api() {
  curl -fsS -H "Authorization: Bearer ${GH_TOKEN}" \
       -H "Accept: application/vnd.github+json" \
       -H "X-GitHub-Api-Version: 2022-11-28" "$@"
}

echo "==> checking the entry is not already present"
if api "https://api.github.com/repos/${UPSTREAM}/contents/README.md" \
    | python3 -c "
import sys, json, base64
d = json.load(sys.stdin)
text = base64.b64decode(d['content']).decode()
sys.exit(0 if 'oleenwang/x402-conformance' in text else 1)
"; then
  echo "    already listed, nothing to do"
  exit 0
fi

echo "==> forking ${UPSTREAM}"
FORK=$(api -X POST "https://api.github.com/repos/${UPSTREAM}/forks" \
  | python3 -c "import sys,json;print(json.load(sys.stdin)['full_name'])")
echo "    fork: ${FORK}"

echo "==> checking out the fork"
git clone -q "https://github.com/${FORK}.git" "${WORKDIR}/repo"
cd "${WORKDIR}/repo"
git checkout -q -b "add/x402-conformance-check"

echo "==> inserting the entry into Security & Analysis"
python3 - "$ENTRY" <<'PY'
import sys

entry = sys.argv[1]
path = "README.md"
with open(path, "r", encoding="utf-8") as fh:
    lines = fh.read().split("\n")

anchor = "### Security & Analysis"
if anchor not in lines:
    raise SystemExit(f"could not find the {anchor!r} section")

if any("oleenwang/x402-conformance" in line for line in lines):
    raise SystemExit("entry already present")

start = lines.index(anchor)
# CONTRIBUTING.md: add new items at the end of the category, before the next heading.
end = len(lines)
for i in range(start + 1, len(lines)):
    if lines[i].startswith("#"):
        end = i
        break
idx = end
while idx > start + 1 and lines[idx - 1].strip() == "":
    idx -= 1
lines.insert(idx, entry)

with open(path, "w", encoding="utf-8") as fh:
    fh.write("\n".join(lines))
print("inserted at line", idx + 1)
PY

git add README.md
git commit -q -m "Add x402 v2 Conformance Audit"
git push -q origin "add/x402-conformance-check"

echo "==> opening the pull request"
BODY_FILE="${SCRIPT_DIR}/.awesome-list-pr.md"
PR=$(api -X POST "https://api.github.com/repos/${UPSTREAM}/pulls" \
  --data "$(python3 - "$TITLE" "$BODY_FILE" "${FORK}" <<'PY'
import json, sys
title, body_path, fork = sys.argv[1], sys.argv[2], sys.argv[3]
with open(body_path, "r", encoding="utf-8") as fh:
    body = fh.read()
# The PR is opened from the fork, so the head must be "owner:branch".
owner = fork.split("/")[0]
print(json.dumps({
    "title": title,
    "head": f"{owner}:add/x402-conformance-check",
    "base": "main",
    "body": body,
}))
PY
)" | python3 -c "import sys,json;d=json.load(sys.stdin);print(d.get('html_url', d))")

echo "==> done"
echo "    ${PR}"
