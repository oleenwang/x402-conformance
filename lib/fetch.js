'use strict';

const http = require('http');
const https = require('https');
const { URL } = require('url');

const USER_AGENT = 'x402-conformance-action/1.0 (+https://github.com/oleenwang/x402-conformance)';
const DEFAULT_TIMEOUT_MS = 30000;

/**
 * Perform one HTTP request and return the status, the lower-cased headers and
 * the raw body. A non-2xx status is a value, not an exception — a 402 is
 * exactly what we are looking for.
 */
function fetchOnce(url, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const timeout = options.timeoutMs || DEFAULT_TIMEOUT_MS;
  const body = options.body === undefined || options.body === null ? null : options.body;

  return new Promise((resolve) => {
    let target;
    try {
      target = new URL(url);
    } catch (err) {
      resolve({ ok: false, status: 0, headers: {}, body: '', error: `invalid URL: ${err.message}` });
      return;
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      resolve({ ok: false, status: 0, headers: {}, body: '', error: `unsupported protocol: ${target.protocol}` });
      return;
    }

    const transport = target.protocol === 'https:' ? https : http;
    const headers = Object.assign(
      {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
      },
      options.headers || {},
    );
    if (body !== null && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    if (body !== null) {
      headers['Content-Length'] = Buffer.byteLength(body);
    }

    const req = transport.request(
      target,
      { method, headers },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const lower = {};
          for (const [key, value] of Object.entries(res.headers)) {
            lower[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value;
          }
          resolve({
            ok: true,
            status: res.statusCode,
            headers: lower,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );

    req.setTimeout(timeout, () => {
      req.destroy(new Error(`timeout after ${timeout}ms`));
    });
    req.on('error', (err) => {
      resolve({ ok: false, status: 0, headers: {}, body: '', error: err.message });
    });
    if (body !== null) req.write(body);
    req.end();
  });
}

/**
 * HEAD first is a cheap reachability probe, but many paid servers answer HEAD
 * with 405, so the real challenge must come from the paid method.
 */
async function probe(url, options = {}) {
  return fetchOnce(url, Object.assign({}, options, { method: 'HEAD' }));
}

module.exports = { fetchOnce, probe, USER_AGENT, DEFAULT_TIMEOUT_MS };
