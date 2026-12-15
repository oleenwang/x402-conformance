#!/usr/bin/env bash
# Regenerate SHA256SUMS.txt from the files that are actually tracked by git.
# Excludes .git/, .verify/ and the manifest itself.
set -eu
cd "$(dirname "$0")"
{
  echo "# sha256 manifest - x402-conformance v1"
  echo "# generated on $(date -Iseconds)"
  echo "# excludes .git/, .verify/ and this manifest"
  echo
  git ls-files -z | grep -zv '^SHA256SUMS.txt$' | sort -z | xargs -0 sha256sum
} > SHA256SUMS.txt
