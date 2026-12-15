'use strict';

const { fetchOnce } = require('./fetch');
const { runChecks, worstSeverity } = require('./checks');
const { renderTable, toJson, toSarif } = require('./report');

const FAIL_ON_LEVELS = { critical: 3, medium: 2, never: 0 };
const SEVERITY_RANK = { critical: 3, medium: 2, low: 1 };

/**
 * Check one endpoint. Never throws — a broken endpoint is a finding, not a
 * crash, so a CI run always produces a report.
 */
async function checkEndpoint(endpoint, options = {}) {
  const method = (options.method || 'POST').toUpperCase();
  const body = options.body === undefined || options.body === null || options.body === ''
    ? null
    : options.body;
  const headers = Object.assign({}, options.headers || {});
  if (body !== null) headers['Content-Type'] = headers['Content-Type'] || 'application/json';

  const res = await fetchOnce(endpoint, { method, body, headers, timeoutMs: options.timeoutMs });

  const { checks, challenge, challengeSource, accepts, primary } = runChecks({
    status: res.status,
    headers: res.headers,
    body: res.body,
    error: res.error,
    endpoint,
  });

  const failures = checks
    .filter((c) => c.status === 'fail' || c.status === 'warn')
    .map((c) => `[${c.status.toUpperCase()}] ${c.title}${c.detail ? ` — ${c.detail}` : ''}`);

  const worst = worstSeverity(checks);
  let verdict = 'pass';
  if (checks.some((c) => c.status === 'fail')) verdict = 'fail';
  else if (checks.some((c) => c.status === 'warn')) verdict = 'warn';

  return {
    endpoint,
    method,
    body: body === null ? '' : body,
    httpStatus: res.status,
    challengeSource,
    acceptsCount: Array.isArray(accepts) ? accepts.length : 0,
    primaryAccept: primary || null,
    rawChallenge: challenge ? JSON.stringify(challenge) : '',
    error: res.error || '',
    checks,
    failures,
    worstSeverity: worst,
    verdict,
  };
}

/** Run the suite over one or more endpoints. */
async function checkEndpoints(endpoints, options = {}) {
  const results = [];
  for (const endpoint of endpoints) {
    results.push(await checkEndpoint(endpoint, options));
    // Politeness gap between endpoints: one request per endpoint, never a burst.
    if (endpoints.length > 1) {
      await new Promise((resolve) => setTimeout(resolve, options.intervalMs || 1000));
    }
  }
  return results;
}

/**
 * Decide whether the CI job should fail, given the `fail-on` threshold.
 * A `warn` finding counts as medium severity.
 */
function shouldFail(results, failOn) {
  const threshold = FAIL_ON_LEVELS[failOn];
  if (threshold === undefined) {
    throw new Error(`unknown fail-on value: ${failOn} (expected critical, medium or never)`);
  }
  if (threshold === 0) return false;
  for (const r of results) {
    for (const c of r.checks) {
      if (c.status !== 'fail' && c.status !== 'warn') continue;
      const rank = c.status === 'warn' ? 2 : SEVERITY_RANK[c.severity] || 1;
      if (rank >= threshold) return true;
    }
  }
  return false;
}

module.exports = { checkEndpoint, checkEndpoints, shouldFail, FAIL_ON_LEVELS };
