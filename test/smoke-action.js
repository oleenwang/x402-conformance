#!/usr/bin/env node
'use strict';

/**
 * Smoke test for the Action entry point (index.js).
 *
 * Emulates what the GitHub runner does for a JavaScript action:
 *   - passes inputs as INPUT_* env vars (note: `fail-on` arrives as INPUT_FAIL-ON)
 *   - sets GITHUB_OUTPUT / GITHUB_STEP_SUMMARY / GITHUB_WORKSPACE
 *   - reads the process exit code
 *
 * The endpoints are served by a local HTTP server built from the captured
 * fixtures, so this runs offline in CI and never touches a third-party host.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const assert = require('assert');
const { execFile } = require('child_process');
const { promisify } = require('util');
const execFileAsync = promisify(execFile);

const ROOT = path.join(__dirname, '..');
const FIX = path.join(__dirname, 'fixtures');

const goodHeader = fs.readFileSync(path.join(FIX, 'good.header.b64'), 'utf8').trim();
const goodBody = fs.readFileSync(path.join(FIX, 'good.challenge.json'), 'utf8');
const badHeader = fs.readFileSync(path.join(FIX, 'bad-eip712-extra.header.b64'), 'utf8').trim();
const badBody = fs.readFileSync(path.join(FIX, 'bad-eip712-extra.challenge.json'), 'utf8');

function startServer() {
  const server = http.createServer((req, res) => {
    if (req.url === '/good') {
      res.writeHead(402, { 'Content-Type': 'application/json', 'PAYMENT-REQUIRED': goodHeader });
      res.end(goodBody);
    } else if (req.url === '/bad') {
      res.writeHead(402, { 'Content-Type': 'application/json', 'PAYMENT-REQUIRED': badHeader });
      res.end(badBody);
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

function parseOutputs(text) {
  const out = {};
  const re = /^([^<\n]+)<<(.+)\n([\s\S]*?)\n\2\n/gm;
  let m;
  while ((m = re.exec(text)) !== null) out[m[1]] = m[3];
  return out;
}

async function runAction(inputs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'x402-action-smoke-'));
  const outFile = path.join(dir, 'github_output.txt');
  const summaryFile = path.join(dir, 'github_summary.md');
  const workspace = path.join(dir, 'ws');
  fs.mkdirSync(workspace);
  fs.writeFileSync(outFile, '');
  fs.writeFileSync(summaryFile, '');

  const env = {
    ...process.env,
    GITHUB_OUTPUT: outFile,
    GITHUB_STEP_SUMMARY: summaryFile,
    GITHUB_WORKSPACE: workspace,
  };
  // The runner uppercases the input name and only replaces spaces with underscores,
  // so a hyphenated input arrives with the hyphen intact.
  for (const [name, value] of Object.entries(inputs)) {
    env[`INPUT_${name.toUpperCase().replace(/ /g, '_')}`] = value;
  }

  // Async spawn on purpose: the fixture HTTP server lives in this process, so
  // the event loop has to stay free to answer the child's request.
  let stdout = '';
  let stderr = '';
  let status = 0;
  try {
    const res = await execFileAsync(process.execPath, ['index.js'], { cwd: ROOT, env, encoding: 'utf8', timeout: 20000 });
    stdout = res.stdout;
    stderr = res.stderr;
  } catch (err) {
    if (err.killed && err.signal) throw new Error(`action timed out or was killed (${err.signal}): ${err.stderr || ''}`);
    if (typeof err.code !== 'number') throw err;
    status = err.code;
    stdout = err.stdout || '';
    stderr = err.stderr || '';
  }
  return {
    status,
    stdout,
    stderr,
    outputs: parseOutputs(fs.readFileSync(outFile, 'utf8')),
    summary: fs.readFileSync(summaryFile, 'utf8'),
    workspace,
  };
}

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok   ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL ${name}\n     ${err.message}`);
  }
}

async function main() {
  const { server, port } = await startServer();
  const base = `http://127.0.0.1:${port}`;
  try {
    await test('conformant endpoint: exit 0, 14/14, passed=true, table in stdout and summary', async () => {
      const r = await runAction({ endpoint: `${base}/good` });
      assert.strictEqual(r.status, 0, `exit ${r.status}: ${r.stderr}`);
      assert.strictEqual(r.outputs.passed, 'true');
      assert.strictEqual(r.outputs.verdict, 'pass');
      const result = JSON.parse(r.outputs.result);
      assert.strictEqual(result.checks.length, 14);
      assert.ok(result.checks.every((c) => c.status === 'pass'));
      assert.match(r.stdout, /14\/14 pass/);
      assert.match(r.summary, /\| endpoint \| checks \| verdict \| http \|/);
      assert.match(r.summary, /14\/14 \| pass \| 402/);
    });

    await test('known-bad endpoint: exit 1 on the default fail-on=critical, eip712 failure reported', async () => {
      const r = await runAction({ endpoint: `${base}/bad` });
      assert.strictEqual(r.status, 1, `exit ${r.status}: ${r.stderr}`);
      assert.strictEqual(r.outputs.passed, 'false');
      assert.strictEqual(r.outputs.verdict, 'fail');
      const result = JSON.parse(r.outputs.result);
      const c = result.checks.find((x) => x.id === 'eip712_domain_extra');
      assert.strictEqual(c.status, 'fail');
      assert.match(c.detail, /accepts\[1\]/);
      assert.match(r.stderr, /::error::x402 conformance failed/);
      assert.match(r.summary, /FAIL/);
    });

    await test('the INPUT_FAIL-ON env name reaches the input parser', async () => {
      const r = await runAction({ endpoint: `${base}/bad`, 'fail-on': 'never' });
      assert.strictEqual(r.status, 0, `exit ${r.status}: ${r.stderr}`);
      assert.strictEqual(r.outputs.passed, 'true');
    });

    await test('format=json prints machine-readable JSON on stdout', async () => {
      const r = await runAction({ endpoint: `${base}/good`, format: 'json' });
      assert.strictEqual(r.status, 0);
      const parsed = JSON.parse(r.stdout);
      // One endpoint -> object, so that `.verdict` works without indexing.
      assert.ok(!Array.isArray(parsed), 'format=json prints an object for a single endpoint');
      assert.strictEqual(parsed.verdict, 'pass');
      assert.strictEqual(parsed.checks.length, 14);
    });

    await test('format=json stdout and the result output carry the same data and shape', async () => {
      const single = await runAction({ endpoint: `${base}/good`, format: 'json' });
      assert.deepStrictEqual(
        JSON.parse(single.stdout),
        JSON.parse(single.outputs.result),
        'stdout JSON must equal the result output for one endpoint',
      );
      const multi = await runAction({ endpoint: `${base}/good,${base}/bad`, format: 'json', 'fail-on': 'never' });
      assert.ok(Array.isArray(JSON.parse(multi.stdout)), 'several endpoints -> array');
      assert.deepStrictEqual(
        JSON.parse(multi.stdout),
        JSON.parse(multi.outputs.result),
        'stdout JSON must equal the result output for several endpoints',
      );
    });

    await test('format=sarif prints SARIF 2.1.0 and writes the file', async () => {
      const r = await runAction({ endpoint: `${base}/bad`, format: 'sarif', 'fail-on': 'never', 'sarif-output': 'out.sarif' });
      assert.strictEqual(r.status, 0);
      const sarif = JSON.parse(r.stdout);
      assert.strictEqual(sarif.version, '2.1.0');
      assert.strictEqual(sarif.runs[0].tool.driver.rules.length, 14);
      assert.strictEqual(sarif.runs[0].results.length, 1);
      assert.strictEqual(sarif.runs[0].results[0].ruleId, 'eip712_domain_extra');
      assert.ok(fs.existsSync(path.join(r.workspace, 'out.sarif')));
      assert.ok(r.outputs.sarif && r.outputs.sarif.endsWith('out.sarif'));
    });

    await test('several endpoints in one run: comma-separated, verdicts joined', async () => {
      const r = await runAction({ endpoint: `${base}/good,${base}/bad`, 'fail-on': 'never' });
      assert.strictEqual(r.status, 0);
      assert.strictEqual(r.outputs.verdict, 'pass,fail');
      const arr = JSON.parse(r.outputs.result);
      assert.strictEqual(arr.length, 2);
      assert.strictEqual(arr[0].endpoint, `${base}/good`);
      assert.strictEqual(arr[1].endpoint, `${base}/bad`);
    });

    await test('a non-402 response fails the check instead of passing silently', async () => {
      const r = await runAction({ endpoint: `${base}/not402` });
      assert.strictEqual(r.status, 1);
      const result = JSON.parse(r.outputs.result);
      assert.strictEqual(result.checks[0].id, 'http_402');
      assert.strictEqual(result.checks[0].status, 'fail');
    });

    await test('missing endpoint input is a usage error (exit 2)', async () => {
      const r = await runAction({});
      assert.strictEqual(r.status, 2);
      assert.match(r.stderr, /input "endpoint" is required/);
    });

    await test('unknown format is a usage error (exit 2)', async () => {
      const r = await runAction({ endpoint: `${base}/good`, format: 'xml' });
      assert.strictEqual(r.status, 2);
      assert.match(r.stderr, /unknown format/);
    });
  } finally {
    server.close();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
