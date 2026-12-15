'use strict';

const { short } = require('./tables');

const STATUS_ICON = { pass: 'PASS', fail: 'FAIL', warn: 'WARN', skip: 'SKIP' };

function countBy(checks) {
  const counts = { pass: 0, fail: 0, warn: 0, skip: 0 };
  for (const c of checks) counts[c.status] = (counts[c.status] || 0) + 1;
  return counts;
}

/** Human readable table, printed to the CI log. */
function renderTable(result) {
  const lines = [];
  lines.push('');
  lines.push('x402 v2 conformance');
  lines.push('='.repeat(78));
  lines.push(`target    : ${result.endpoint}`);
  lines.push(`request   : ${result.method} ${result.endpoint}`);
  lines.push(`challenge : ${result.challengeSource}`);
  const counts = countBy(result.checks);
  lines.push(`result    : ${counts.pass}/${result.checks.length} pass, ${counts.fail} fail, ${counts.warn} warn, ${counts.skip} skipped`);
  lines.push('');
  const idWidth = Math.max(...result.checks.map((c) => c.id.length), 4);
  const titleWidth = Math.max(...result.checks.map((c) => c.title.length), 10);
  lines.push(
    `${'#'.padStart(3)}  ${'CHECK'.padEnd(idWidth)}  ${'RESULT'.padEnd(6)}  ${'DETAIL'.padEnd(0)}`.trimEnd(),
  );
  lines.push('-'.repeat(78));
  result.checks.forEach((c, i) => {
    lines.push(
      `${String(i + 1).padStart(3)}  ${c.id.padEnd(idWidth)}  ${STATUS_ICON[c.status].padEnd(6)}  ${c.title}`,
    );
    if (c.detail) {
      lines.push(`${' '.repeat(3)}  ${' '.repeat(idWidth)}  ${' '.repeat(6)}  -> ${c.detail}`);
    }
  });
  lines.push('');
  lines.push(`verdict   : ${result.verdict.toUpperCase()} (${result.worstSeverity || 'no issues'})`);
  if (result.failures.length) {
    lines.push('');
    lines.push('failures:');
    for (const f of result.failures) lines.push(`  - ${f}`);
  }
  lines.push('');
  return lines.join('\n');
}

/** Machine readable summary — also what the `result` output carries. */
function toJson(result) {
  return {
    endpoint: result.endpoint,
    method: result.method,
    status: result.httpStatus,
    challengeSource: result.challengeSource,
    verdict: result.verdict,
    worstSeverity: result.worstSeverity,
    passed: result.checks.filter((c) => c.status === 'pass').length,
    total: result.checks.length,
    counts: countBy(result.checks),
    failures: result.failures,
    checks: result.checks.map((c) => ({
      id: c.id,
      title: c.title,
      status: c.status,
      severity: c.severity,
      detail: c.detail,
    })),
    rawChallenge: result.rawChallenge || null,
  };
}

/**
 * SARIF 2.1.0 — lets GitHub Code Scanning show the failures inline.
 * https://docs.github.com/en/code-security/code-scanning/integrating-with-code-scanning/uploading-a-sarif-file-to-github
 */
function toSarif(results) {
  const rules = [];
  const ruleIndex = new Map();
  results.forEach((r) => {
    r.checks.forEach((c) => {
      if (ruleIndex.has(c.id)) return;
      ruleIndex.set(c.id, rules.length);
      rules.push({
        id: c.id,
        name: c.id,
        shortDescription: { text: c.title },
        fullDescription: { text: c.title },
        defaultConfiguration: { level: c.severity === 'critical' ? 'error' : (c.severity === 'medium' ? 'warning' : 'note') },
        properties: { tags: ['x402', 'v2', 'conformance'] },
      });
    });
  });

  const sarifResults = [];
  results.forEach((r) => {
    r.checks.forEach((c) => {
      if (c.status === 'pass' || c.status === 'skip') return;
      sarifResults.push({
        ruleId: c.id,
        ruleIndex: ruleIndex.get(c.id),
        level: c.severity === 'critical' ? 'error' : (c.severity === 'medium' ? 'warning' : 'note'),
        message: { text: `${c.title}${c.detail ? ` — ${c.detail}` : ''}` },
        locations: [
          {
            physicalLocation: {
              artifactLocation: { uri: r.endpoint },
              region: { startLine: 1 },
            },
          },
        ],
      });
    });
  });

  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'x402-conformance',
            version: '1.0.0',
            informationUri: 'https://github.com/oleenwang/x402-conformance',
            rules,
          },
        },
        results: sarifResults,
      },
    ],
  };
}

module.exports = { renderTable, toJson, toSarif, countBy, STATUS_ICON };
