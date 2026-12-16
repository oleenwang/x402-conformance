#!/usr/bin/env node
'use strict';

/**
 * x402 v2 Conformance Audit — GitHub Action entry point.
 *
 * Reads the inputs from INPUT_* environment variables (that is how GitHub
 * passes `inputs:` to a JavaScript action), runs the 14 v2 conformance checks
 * against every endpoint and writes the summary to GITHUB_OUTPUT.
 *
 * No dependencies: only the Node standard library.
 */

const fs = require('fs');
const path = require('path');
const { checkEndpoints, shouldFail } = require('./lib/runner');
const { renderTable, toJson, toSarif } = require('./lib/report');

function getInput(name, fallback = '') {
  // The Actions runner builds the env var name from the input name by
  // uppercasing and replacing SPACES with underscores only, so `fail-on`
  // arrives as INPUT_FAIL-ON. Also accept the underscore form for local runs.
  const upper = name.toUpperCase();
  const keys = [
    `INPUT_${upper.replace(/ /g, '_')}`,
    `INPUT_${upper.replace(/[ -]/g, '_')}`,
  ];
  for (const key of keys) {
    const raw = process.env[key];
    if (raw === undefined || raw === null) continue;
    const trimmed = String(raw).trim();
    if (trimmed !== '') return trimmed;
  }
  return fallback;
}

function parseEndpoints(raw) {
  return String(raw)
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function appendOutput(name, value) {
  const file = process.env.GITHUB_OUTPUT;
  if (!file) return;
  const delimiter = `ghadelimiter_${name}_${Date.now()}`;
  fs.appendFileSync(file, `${name}<<${delimiter}\n${value}\n${delimiter}\n`, 'utf8');
}

function appendSummary(text) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (!file) return;
  fs.appendFileSync(file, `${text}\n`, 'utf8');
}

function writeSarifFile(results, targetPath) {
  const base = process.env.GITHUB_WORKSPACE || process.cwd();
  const target = targetPath
    ? (path.isAbsolute(targetPath) ? targetPath : path.join(base, targetPath))
    : path.join(base, 'x402-conformance.sarif');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${JSON.stringify(toSarif(results), null, 2)}\n`, 'utf8');
  return target;
}

function markdownSummary(results) {
  const rows = [];
  for (const r of results) {
    const passed = r.checks.filter((c) => c.status === 'pass').length;
    rows.push(`| \`${r.endpoint}\` | ${passed}/${r.checks.length} | ${r.verdict} | ${r.httpStatus} |`);
  }
  const out = [];
  out.push('## x402 v2 conformance');
  out.push('');
  out.push('| endpoint | checks | verdict | http |');
  out.push('| --- | --- | --- | --- |');
  out.push(...rows);
  for (const r of results) {
    const bad = r.checks.filter((c) => c.status === 'fail' || c.status === 'warn');
    if (!bad.length) continue;
    out.push('');
    out.push(`### ${r.endpoint}`);
    out.push('');
    for (const c of bad) {
      out.push(`- **${c.status.toUpperCase()}** ${c.title}${c.detail ? ` — ${c.detail}` : ''}`);
    }
  }
  return out.join('\n');
}

async function main() {
  const endpointInput = getInput('endpoint');
  if (!endpointInput) {
    console.error('::error::input "endpoint" is required');
    process.exitCode = 2;
    return;
  }
  const endpoints = parseEndpoints(endpointInput);
  if (!endpoints.length) {
    console.error('::error::input "endpoint" did not contain any URL');
    process.exitCode = 2;
    return;
  }

  const method = getInput('method', 'POST');
  const body = getInput('body', '');
  const failOn = getInput('fail-on', 'critical');
  const format = getInput('format', 'table');
  const sarifOutput = getInput('sarif-output', '');
  const timeoutSeconds = Number(getInput('timeout', '30'));
  const timeoutMs = timeoutSeconds * 1000;

  if (!['table', 'json', 'sarif'].includes(format)) {
    console.error(`::error::unknown format "${format}" (expected table, json or sarif)`);
    process.exitCode = 2;
    return;
  }
  if (!['critical', 'medium', 'never'].includes(failOn)) {
    console.error(`::error::unknown fail-on "${failOn}" (expected critical, medium or never)`);
    process.exitCode = 2;
    return;
  }
  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) {
    console.error(`::error::timeout must be a positive number of seconds`);
    process.exitCode = 2;
    return;
  }

  // Keep stdout machine-readable for format=json / format=sarif.
  const log = format === 'table' ? console.log : console.error;
  log(`x402-conformance: checking ${endpoints.length} endpoint(s)`);
  log(`  fail-on: ${failOn} | format: ${format} | method: ${method}`);

  let results;
  try {
    results = await checkEndpoints(endpoints, { method, body, timeoutMs });
  } catch (err) {
    console.error(`::error::${err && err.message ? err.message : String(err)}`);
    process.exitCode = 2;
    return;
  }

  // The `result` output and the `format=json` stdout carry the same data, so
  // they must have the same shape: one endpoint -> object, several -> array.
  const summary = results.map(toJson);
  const payload = summary.length === 1 ? summary[0] : summary;

  if (format === 'json') {
    console.log(JSON.stringify(payload, null, 2));
  } else if (format === 'sarif') {
    console.log(JSON.stringify(toSarif(results), null, 2));
  } else {
    for (const r of results) console.log(renderTable(r));
  }

  const failing = shouldFail(results, failOn);
  appendOutput('result', JSON.stringify(payload));
  appendOutput('passed', String(!failing));
  appendOutput('verdict', summary.map((s) => s.verdict).join(','));
  appendSummary(markdownSummary(results));

  if (format === 'sarif' || sarifOutput) {
    const target = writeSarifFile(results, sarifOutput);
    console.error(`sarif written to ${target}`);
    appendOutput('sarif', target);
  }

  if (failing) {
    const worst = results
      .flatMap((r) => r.checks)
      .filter((c) => c.status === 'fail' || c.status === 'warn')
      .map((c) => c.title)
      .join('; ');
    console.error(`::error::x402 conformance failed (fail-on=${failOn}): ${worst}`);
    process.exitCode = 1;
    return;
  }
  log('x402-conformance: all endpoints pass the configured threshold.');
}

main().catch((err) => {
  console.error(`::error::unexpected failure: ${err && err.stack ? err.stack : String(err)}`);
  process.exitCode = 2;
});
