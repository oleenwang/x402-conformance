#!/usr/bin/env bash
#
# Publish this repository to GitHub: push main, point tag v1 at this commit and
# update the v1 release body.
#
# Usage:
#   GH_TOKEN=<pat> ./publish.sh
#
# The token needs the `repo` scope (contents write).
#
# IMPORTANT — read before running:
#   oleenwang/x402-conformance already has a published v1 (commit 4059c1ff, the
#   earlier Python prototype: x402check.py + composite action.yml) and a v1
#   Release pointing at it.  This tree is the Node.js GitHub Action requested by
#   the task (node20, 14 checks, zero dependencies).
#
#   Running this script therefore:
#     1. replaces remote main with this tree (force-with-lease),
#     2. force-moves tag v1 onto the new commit,
#     3. rewrites the v1 Release body from .release-notes.md.
#
#   If you would rather keep the Python v1 untouched, run with TAG=v2:
#     GH_TOKEN=<pat> TAG=v2 ./publish.sh
#   (then main becomes Node, v1 stays on the old commit, and v2 is the Node release).

set -eu

REPO_SLUG="oleenwang/x402-conformance"
REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
TAG="${TAG:-v1}"
RELEASE_NAME="x402 v2 Conformance Audit ${TAG}"

if [ -z "${GH_TOKEN:-}" ]; then
  echo "error: GH_TOKEN is not set" >&2
  echo "usage: GH_TOKEN=<pat> ./publish.sh" >&2
  exit 2
fi

if ! command -v curl >/dev/null 2>&1; then
  echo "error: curl is required" >&2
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
node --check "${REPO_DIR}/index.js"
for f in "${REPO_DIR}"/lib/*.js "${REPO_DIR}"/bin/*.js "${REPO_DIR}"/test/*.js; do
  node --check "$f"
done
node "${REPO_DIR}/test/run-tests.js"
node "${REPO_DIR}/test/smoke-action.js"

cd "${REPO_DIR}"
if [ -n "$(git status --porcelain)" ]; then
  echo "error: working tree is not clean — commit first" >&2
  git status --short >&2
  exit 2
fi
HEAD_SHA="$(git rev-parse HEAD)"
echo "    HEAD: ${HEAD_SHA}"

if git remote get-url origin >/dev/null 2>&1; then
  git remote set-url origin "https://github.com/${REPO_SLUG}.git"
else
  git remote add origin "https://github.com/${REPO_SLUG}.git"
fi

# GitHub smart HTTP accepts an HTTP basic header for a PAT.
BASIC="$(printf 'x-access-token:%s' "${GH_TOKEN}" | base64 | tr -d '\n')"

git_auth() {
  GIT_TERMINAL_PROMPT=0 git \
    -c "http.https://github.com/.extraheader=AUTHORIZATION: basic ${BASIC}" "$@"
}

# This machine's global git config rewrites https://github.com/ to
# https://gh-proxy.com/https://github.com/ (a pull-through mirror).  That mirror
# does not accept the Authorization header, so an authenticated push through it
# fails with "could not read Username".  Publish straight to github.com instead,
# keeping only the commit identity from the global config.
GIT_CONFIG_GLOBAL="${TMP_DIR}/gitconfig"
{
  echo "[user]"
  echo "    name = $(git config --global user.name 2>/dev/null || echo 'WANG QI')"
  echo "    email = $(git config --global user.email 2>/dev/null || echo 'oleenwang@users.noreply.github.com')"
} > "${GIT_CONFIG_GLOBAL}"
export GIT_CONFIG_GLOBAL

echo "==> fetching remote main"
if git_auth fetch -q origin main; then
  REMOTE_MAIN_SHA="$(git rev-parse origin/main)"
  echo "    remote main: ${REMOTE_MAIN_SHA}"
else
  REMOTE_MAIN_SHA=""
  echo "    remote main does not exist yet"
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

echo "==> pointing tag ${TAG} at ${HEAD_SHA}"
git tag -fa "${TAG}" -m "x402 v2 Conformance Audit ${TAG}" "${HEAD_SHA}" >/dev/null
git_auth push -q --force origin "refs/tags/${TAG}"
echo "    tag ${TAG} pushed (force)"

echo "==> creating or updating the release"
node "${REPO_DIR}/.make_release.js" "${REPO_SLUG}" "${TAG}" "${REPO_DIR}/.release-notes.md" \
  | TAG="${TAG}" RELEASE_NAME="${RELEASE_NAME}" node -e '
    let raw = "";
    process.stdin.on("data", (c) => { raw += c; });
    process.stdin.on("end", () => {
      const p = JSON.parse(raw);
      p.name = process.env.RELEASE_NAME;
      process.stdout.write(JSON.stringify(p));
    });
  ' > "${TMP_DIR}/release.json"

if RELEASE_JSON="$(api "${API}/repos/${REPO_SLUG}/releases/tags/${TAG}")"; then
  RELEASE_ID="$(printf '%s' "${RELEASE_JSON}" | node -e '
    let raw = "";
    process.stdin.on("data", (c) => { raw += c; });
    process.stdin.on("end", () => { process.stdout.write(String(JSON.parse(raw).id)); });
  ')"
  node -e '
    const fs = require("fs");
    const p = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    process.stdout.write(JSON.stringify({ name: p.name, body: p.body }));
  ' "${TMP_DIR}/release.json" > "${TMP_DIR}/release-patch.json"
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
echo "  curl -s https://api.github.com/repos/${REPO_SLUG}/releases/tags/${TAG}"
echo "  curl -s https://raw.githubusercontent.com/${REPO_SLUG}/${TAG}/action.yml | head"
