#!/usr/bin/env node
'use strict';

/**
 * Offline conformance-suite test.
 *
 * Runs the 14 checks against captured challenges so the logic is verifiable
 * without touching the network. `npm test` / `node test/run-tests.js`.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { runChecks } = require('../lib/checks');
const { toSarif } = require('../lib/report');

const FIX = path.join(__dirname, 'fixtures');

function loadJson(name) {
  return JSON.parse(fs.readFileSync(path.join(FIX, name), 'utf8'));
}
function loadB64(name) {
  return fs.readFileSync(path.join(FIX, name), 'utf8').trim();
}

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`ok   ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL ${name}\n     ${err.message}`);
  }
}

function byId(checks, id) {
  return checks.find((c) => c.id === id);
}

/* ------------------------------------------------------------------ */
test('a conformant v2 challenge passes all 14 checks', () => {
  const challenge = loadJson('good.challenge.json');
  const header = loadB64('good.header.b64');
  const { checks } = runChecks({
    status: 402,
    headers: { 'payment-required': header },
    body: JSON.stringify(challenge),
    endpoint: 'https://api.example.com/v1/thing',
  });
  assert.strictEqual(checks.length, 14, `expected 14 checks, got ${checks.length}`);
  const notPass = checks.filter((c) => c.status !== 'pass');
  assert.deepStrictEqual(notPass.map((c) => `${c.id}:${c.status}:${c.detail}`), [],
    `expected all pass, got: ${JSON.stringify(notPass, null, 2)}`);
});

test('a legacy v1 body that quotes the same price passes header_body_agreement', () => {
  const challenge = loadJson('good.challenge.json');
  const header = loadB64('good.header.b64');
  const stale = loadJson('stale-v1-body.challenge.json');
  const { checks } = runChecks({
    status: 402,
    headers: { 'payment-required': header },
    body: JSON.stringify(stale),
  });
  const c = byId(checks, 'header_body_agreement');
  assert.ok(c, 'header_body_agreement check missing');
  assert.strictEqual(c.status, 'pass', `expected pass, got ${c.status}: ${c.detail}`);
  assert.match(c.detail, /same quote/);
});

test('a body whose price disagrees with the header fails header_body_agreement', () => {
  const challenge = loadJson('good.challenge.json');
  const header = loadB64('good.header.b64');
  const stale = loadJson('stale-v1-body.challenge.json');
  stale.accepts[0].maxAmountRequired = '99999';
  const { checks } = runChecks({
    status: 402,
    headers: { 'payment-required': header },
    body: JSON.stringify(stale),
  });
  const c = byId(checks, 'header_body_agreement');
  assert.strictEqual(c.status, 'fail');
  assert.match(c.detail, /body amount 99999 != header 20000/);
});

test('pricing metadata inside extra fails eip712_domain_extra on the offending accept', () => {
  const challenge = loadJson('bad-eip712-extra.challenge.json');
  const header = loadB64('bad-eip712-extra.header.b64');
  const { checks } = runChecks({
    status: 402,
    headers: { 'payment-required': header },
    body: JSON.stringify(challenge),
  });
  const c = byId(checks, 'eip712_domain_extra');
  assert.ok(c, 'eip712_domain_extra check missing');
  assert.strictEqual(c.status, 'fail');
  assert.match(c.detail, /accepts\[1\]/);
  assert.match(c.detail, /eurUsdRate/);
  // The clean first accept must not be what fails the check.
  assert.ok(!/accepts\[0\]/.test(c.detail), 'the clean accept should not be reported');
});

test('a non-402 status fails http_402', () => {
  const { checks } = runChecks({ status: 200, headers: {}, body: '{}' });
  const c = byId(checks, 'http_402');
  assert.strictEqual(c.status, 'fail');
  assert.match(c.detail, /got HTTP 200/);
});

test('an unreachable endpoint fails http_402 instead of crashing', () => {
  const { checks } = runChecks({ status: 0, headers: {}, body: '', error: 'ECONNREFUSED' });
  const c = byId(checks, 'http_402');
  assert.strictEqual(c.status, 'fail');
  assert.match(c.detail, /unreachable/);
});

test('a missing PAYMENT-REQUIRED header fails the header check', () => {
  const { checks } = runChecks({ status: 402, headers: {}, body: '' });
  const c = byId(checks, 'payment_required_header');
  assert.strictEqual(c.status, 'fail');
  // Downstream checks cannot run, so they are skipped rather than failed.
  const skipped = checks.filter((x) => x.status === 'skip');
  assert.strictEqual(skipped.length, 12, `expected 12 skipped checks, got ${skipped.length}`);
});

test('a non-base64 PAYMENT-REQUIRED header fails the header check', () => {
  const { checks } = runChecks({
    status: 402, headers: { 'payment-required': 'not base64 !!!' }, body: '',
  });
  const c = byId(checks, 'payment_required_header');
  assert.strictEqual(c.status, 'fail');
});

test('a decimal amount fails amount_atomic', () => {
  const challenge = loadJson('good.challenge.json');
  challenge.accepts[0].amount = '0.002';
  const header = Buffer.from(JSON.stringify(challenge)).toString('base64');
  const { checks } = runChecks({ status: 402, headers: { 'payment-required': header }, body: '' });
  const c = byId(checks, 'amount_atomic');
  assert.strictEqual(c.status, 'fail');
  assert.match(c.detail, /must be an integer/);
});

test('a non-CAIP-2 network fails network_caip2', () => {
  const challenge = loadJson('good.challenge.json');
  challenge.accepts[0].network = 'base';
  const header = Buffer.from(JSON.stringify(challenge)).toString('base64');
  const { checks } = runChecks({ status: 402, headers: { 'payment-required': header }, body: '' });
  const c = byId(checks, 'network_caip2');
  assert.strictEqual(c.status, 'fail');
});

test('a malformed payTo fails pay_to_address', () => {
  const challenge = loadJson('good.challenge.json');
  challenge.accepts[0].payTo = '0x1234';
  const header = Buffer.from(JSON.stringify(challenge)).toString('base64');
  const { checks } = runChecks({ status: 402, headers: { 'payment-required': header }, body: '' });
  const c = byId(checks, 'pay_to_address');
  assert.strictEqual(c.status, 'fail');
});

test('maxTimeoutSeconds above 300 is a medium failure', () => {
  const challenge = loadJson('good.challenge.json');
  challenge.accepts[0].maxTimeoutSeconds = 900;
  const header = Buffer.from(JSON.stringify(challenge)).toString('base64');
  const { checks } = runChecks({ status: 402, headers: { 'payment-required': header }, body: '' });
  const c = byId(checks, 'max_timeout');
  assert.strictEqual(c.status, 'fail');
  assert.strictEqual(c.severity, 'medium');
});

test('extensions without bazaar is a medium failure', () => {
  const challenge = loadJson('good.challenge.json');
  challenge.extensions = { other: { info: {} } };
  const header = Buffer.from(JSON.stringify(challenge)).toString('base64');
  const { checks } = runChecks({ status: 402, headers: { 'payment-required': header }, body: '' });
  const c = byId(checks, 'bazaar_extension');
  assert.strictEqual(c.status, 'fail');
  assert.strictEqual(c.severity, 'medium');
});

test('no extensions object skips the bazaar check', () => {
  const challenge = loadJson('good.challenge.json');
  delete challenge.extensions;
  const header = Buffer.from(JSON.stringify(challenge)).toString('base64');
  const { checks } = runChecks({ status: 402, headers: { 'payment-required': header }, body: '' });
  const c = byId(checks, 'bazaar_extension');
  assert.strictEqual(c.status, 'skip');
  assert.strictEqual(checks.length, 14);
});

test('the suite always produces exactly 14 checks', () => {
  const challenge = loadJson('good.challenge.json');
  const header = loadB64('good.header.b64');
  const { checks } = runChecks({
    status: 402, headers: { 'payment-required': header }, body: JSON.stringify(challenge),
  });
  assert.strictEqual(checks.length, 14);
  const ids = checks.map((c) => c.id);
  assert.strictEqual(new Set(ids).size, 14, 'check ids must be unique');
});

test('SARIF output is valid-shaped 2.1.0 and only reports failures', () => {
  const challenge = loadJson('bad-eip712-extra.challenge.json');
  const header = loadB64('bad-eip712-extra.header.b64');
  const { checks } = runChecks({
    status: 402, headers: { 'payment-required': header }, body: JSON.stringify(challenge),
  });
  const sarif = toSarif([{ endpoint: 'https://example.com/api/pulse', checks }]);
  assert.strictEqual(sarif.version, '2.1.0');
  assert.strictEqual(sarif.runs.length, 1);
  const results = sarif.runs[0].results;
  assert.ok(results.length >= 1, 'expected at least one SARIF result');
  for (const r of results) {
    assert.ok(['error', 'warning', 'note'].includes(r.level));
    assert.ok(r.message && r.message.text);
  }
  assert.ok(results.some((r) => r.ruleId === 'eip712_domain_extra'));
});

/* ------------------------------------------------------------------ */
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
