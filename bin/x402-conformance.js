#!/usr/bin/env node
'use strict';

/**
 * Command line front end — the same engine the GitHub Action uses.
 *
 *   node bin/x402-conformance.js https://api.example.com/v1/thing
 *   node bin/x402-conformance.js --fail-on medium --format json https://a https://b
 *
 * Exit code 0 = pass, 1 = failing check, 2 = usage / runtime error.
 */

const { checkEndpoints, shouldFail } = require('../lib/runner');
const { renderTable, toJson, toSarif } = require('../lib/report');

function usage() {
  console.log(`usage: x402-conformance [options] <endpoint> [<endpoint> ...]

options:
  --method <M>      HTTP method for the unpaid request (default POST)
  --body <JSON>     JSON request body
  --fail-on <L>     critical | medium | never (default critical)
  --format <F>      table | json | sarif (default table)
  --sarif <FILE>    write a SARIF report to FILE
  --timeout <SEC>   per-request timeout in seconds (default 30)
  --interval <MS>   delay between endpoints (default 1000)
  -h, --help        show this help`);
}

function parseArgs(argv) {
  const opts = { method: 'POST', body: '', failOn: 'critical', format: 'table', sarif: '', timeout: 30, intervalMs: 1000 };
  const endpoints = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') { usage(); process.exit(0); }
    else if (arg === '--method') opts.method = argv[++i];
    else if (arg === '--body') opts.body = argv[++i];
    else if (arg === '--fail-on') opts.failOn = argv[++i];
    else if (arg === '--format') opts.format = argv[++i];
    else if (arg === '--sarif') opts.sarif = argv[++i];
    else if (arg === '--timeout') opts.timeout = Number(argv[++i]);
    else if (arg === '--interval') opts.intervalMs = Number(argv[++i]);
    else if (arg.startsWith('--')) { console.error(`unknown option: ${arg}`); usage(); process.exit(2); }
    else endpoints.push(arg);
  }
  return { opts, endpoints };
}

async function main() {
  const { opts, endpoints } = parseArgs(process.argv.slice(2));
  if (!endpoints.length) {
    console.error('no endpoint given');
    usage();
    process.exit(2);
  }
  const results = await checkEndpoints(endpoints, {
    method: opts.method,
    body: opts.body,
    timeoutMs: opts.timeout * 1000,
    intervalMs: opts.intervalMs,
  });

  const summary = results.map(toJson);
  // Same shape as the Action's `result` output: one endpoint -> object,
  // several -> array. Keeps `jq '.verdict'` working for the common case.
  const payload = summary.length === 1 ? summary[0] : summary;

  if (opts.format === 'json') {
    console.log(JSON.stringify(payload, null, 2));
  } else if (opts.format === 'sarif') {
    console.log(JSON.stringify(toSarif(results), null, 2));
  } else {
    for (const r of results) console.log(renderTable(r));
  }

  if (opts.sarif) {
    require('fs').writeFileSync(opts.sarif, `${JSON.stringify(toSarif(results), null, 2)}\n`, 'utf8');
    console.log(`sarif written to ${opts.sarif}`);
  }

  process.exit(shouldFail(results, opts.failOn) ? 1 : 0);
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : String(err));
  process.exit(2);
});
