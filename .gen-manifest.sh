#!/usr/bin/env bash
# Regenerate SHA256SUMS.txt from the files that are actually tracked by git.
# Excludes .git/, .verify/ and the manifest itself.
#
# The manifest is deterministic: no timestamp, so the file content (and its
# own sha256) only changes when a tracked file changes.  Verify with:
#   sha256sum -c SHA256SUMS.txt
set -eu
cd "$(dirname "$0")"
{
  echo "# sha256 manifest - x402-conformance v1"
  echo "# covers every tracked file except this manifest"
  echo "# verify with: sha256sum -c SHA256SUMS.txt"
  echo
  git ls-files -z | grep -zv '^SHA256SUMS.txt$' | sort -z | xargs -0 sha256sum
} > SHA256SUMS.txt
