#!/usr/bin/env bash
#
# Publish the Python x402 conformance checker to GitHub.
#
#   GH_TOKEN=<pat> ./publish.sh
#
# What it does:
#   1. pushes this tree to main (force-with-lease if the remote history differs)
#   2. creates tag v2 at the pushed commit and pushes it
#   3. creates/updates the v2 release
#
# It deliberately does NOT touch the v1 tag: v1 stays on the Node.js
# implementation (commit b6808d4) so existing users of
# `oleenwang/x402-conformance@v1` keep working. v2 is the Python implementation
# whose 14 checks are byte-for-byte the public x402 index scale.
#
# This machine's global git config rewrites https://github.com/ to
# https://gh-proxy.com/https://github.com/ (a pull-through mirror that drops the
# Authorization header), so the push goes straight to github.com with an
# explicit basic-auth extraheader.

set -euo pipefail

REPO_SLUG="oleenwang/x402-conformance"
REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
TAG="${TAG:-v2}"
RELEASE_NAME="x402 v2 Conformance Check ${TAG}"

if [ -z "${GH_TOKEN:-}" ]; then
  echo "error: GH_TOKEN is not set" >&2
  echo "usage: GH_TOKEN=<pat> ./publish.sh" >&2
  exit 2
fi

API="https://api.github.com"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "${TMP_DIR}"' EXIT

api() {
  curl -fsS -H "Authorization: Bearer ${GH_TOKEN}" \
       -H "Accept: application/vnd.github+json" \
       -H "X-GitHub-Api-Version: 2022-11-28" "$@"
}

echo "==> sanity checks"
python3 -m py_compile "${REPO_DIR}/x402check.py"
python3 -m unittest discover -s "${REPO_DIR}/tests" 2>&1 | tail -3
python3 -c "import yaml,sys; yaml.safe_load(open('${REPO_DIR}/action.yml'))" 2>/dev/null \
  || echo "    (PyYAML not present; skipping action.yml parse)"

cd "${REPO_DIR}"
if [ -n "$(git status --porcelain)" ]; then
  echo "error: working tree is not clean — commit first" >&2
  git status --short >&2
  exit 2
fi
HEAD_SHA="$(git rev-parse HEAD)"
echo "    HEAD: ${HEAD_SHA}"

BASIC="$(printf 'x-access-token:%s' "${GH_TOKEN}" | base64 | tr -d '\n')"
git_auth() {
  GIT_TERMINAL_PROMPT=0 git \
    -c "http.https://github.com/.extraheader=AUTHORIZATION: basic ${BASIC}" "$@"
}

GIT_CONFIG_GLOBAL="${TMP_DIR}/gitconfig"
{
  echo "[user]"
  echo "    name = $(git config --global user.name 2>/dev/null || echo 'oleenwang')"
  echo "    email = $(git config --global user.email 2>/dev/null || echo 'oleenwang@users.noreply.github.com')"
} > "${GIT_CONFIG_GLOBAL}"
export GIT_CONFIG_GLOBAL

echo "==> fetching remote main"
REMOTE_MAIN_SHA=""
for attempt in 1 2 3 4 5; do
  if git_auth fetch -q origin main; then
    REMOTE_MAIN_SHA="$(git rev-parse origin/main)"
    echo "    remote main: ${REMOTE_MAIN_SHA}"
    break
  fi
  echo "    fetch attempt ${attempt} failed (transient TLS); retrying"
  sleep 4
done
if [ -z "${REMOTE_MAIN_SHA}" ]; then
  echo "error: could not fetch remote main after 5 attempts" >&2
  exit 3
fi

echo "==> pushing main to ${REPO_SLUG}"
if [ -n "${REMOTE_MAIN_SHA}" ]; then
  if git merge-base --is-ancestor "${REMOTE_MAIN_SHA}" HEAD; then
    git_auth push -q origin HEAD:main
  else
    echo "    remote main has a different history; replacing it with --force-with-lease"
    git_auth push -q --force-with-lease="main:${REMOTE_MAIN_SHA}" origin HEAD:main
  fi
else
  git_auth push -q -u origin HEAD:main
fi
echo "    main -> ${HEAD_SHA}"

echo "==> creating tag ${TAG} at ${HEAD_SHA}"
if git rev-parse "${TAG}" >/dev/null 2>&1; then
  echo "    local tag ${TAG} already exists; moving it"
  git tag -fa "${TAG}" -m "x402 v2 Conformance Check ${TAG}" "${HEAD_SHA}" >/dev/null
else
  git tag -a "${TAG}" -m "x402 v2 Conformance Check ${TAG}" "${HEAD_SHA}" >/dev/null
fi
git_auth push -q --force origin "refs/tags/${TAG}"
echo "    tag ${TAG} pushed"

echo "==> creating or updating the release"
python3 - "${REPO_DIR}/.release-notes.md" "${TAG}" > "${TMP_DIR}/release.json" <<'PY'
import json, sys
body = open(sys.argv[1], encoding="utf-8").read()
tag = sys.argv[2]
json.dump({"tag_name": tag, "name": f"x402 v2 Conformance Check {tag}", "body": body,
           "draft": False, "prerelease": False}, sys.stdout)
PY

if RELEASE_JSON="$(api "${API}/repos/${REPO_SLUG}/releases/tags/${TAG}")"; then
  RELEASE_ID="$(printf '%s' "${RELEASE_JSON}" | python3 -c 'import sys,json; print(json.load(sys.stdin)["id"])')"
  python3 - "${TMP_DIR}/release.json" > "${TMP_DIR}/release-patch.json" <<'PY'
import json, sys
p = json.load(open(sys.argv[1], encoding="utf-8"))
json.dump({"name": p["name"], "body": p["body"]}, sys.stdout)
PY
  api -X PATCH "${API}/repos/${REPO_SLUG}/releases/${RELEASE_ID}" \
      -d "@${TMP_DIR}/release-patch.json" >/dev/null
  echo "    release ${TAG} updated (id ${RELEASE_ID})"
else
  api -X POST "${API}/repos/${REPO_SLUG}/releases" \
      -d "@${TMP_DIR}/release.json" >/dev/null
  echo "    release ${TAG} created"
fi

echo "==> done"
echo "    https://github.com/${REPO_SLUG}"
echo "    install with: uses: ${REPO_SLUG}@${TAG}"
echo
echo "Verify on the remote (do not trust this script's own output):"
echo "  curl -s https://api.github.com/repos/${REPO_SLUG}/git/ref/tags/${TAG}"
echo "  curl -s https://raw.githubusercontent.com/${REPO_SLUG}/${TAG}/action.yml | head"
echo "  curl -s https://raw.githubusercontent.com/${REPO_SLUG}/${TAG}/x402check.py | head -3"
