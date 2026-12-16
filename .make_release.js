#!/usr/bin/env node
'use strict';

// Build the GitHub release payload as JSON on stdout.
const fs = require('fs');

const [, , repoSlug, tag, notesPath] = process.argv;
if (!repoSlug || !tag || !notesPath) {
  console.error('usage: .make_release.js <owner/repo> <tag> <release-notes.md>');
  process.exit(2);
}

const body = fs.readFileSync(notesPath, 'utf8');
const payload = {
  tag_name: tag,
  name: 'x402 v2 Conformance Audit v1',
  body,
  draft: false,
  prerelease: false,
};
process.stdout.write(JSON.stringify(payload));
