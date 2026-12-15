'use strict';

const {
  KNOWN_EIP712_DOMAINS,
  FORBIDDEN_EXTRA_KEYS,
  normalizeNetwork,
  networkNamespace,
  isCaip2,
  isEvmAddress,
  isBase58Address,
  isAtomicAmount,
  amountIsPositive,
} = require('./tables');

/**
 * The 14 checks of the x402 v2 conformance suite.
 *
 * Every check returns { id, title, status, severity, detail }.
 *   status   : pass | fail | warn | skip
 *   severity : critical | medium | low  (only meaningful when status != pass)
 *
 * `critical` failures break a CI job by default (see the `fail-on` input).
 */

const SEVERITY_RANK = { critical: 3, medium: 2, low: 1 };

function result(id, title, status, severity, detail) {
  return { id, title, status, severity: status === 'pass' ? 'none' : severity, detail: detail || '' };
}

/** Decode a base64 header value into a JS object, or null. */
function decodeChallengeHeader(raw) {
  if (typeof raw !== 'string' || raw.length === 0) return { ok: false, error: 'header absent' };
  const trimmed = raw.trim();
  if (!/^[A-Za-z0-9+/=\r\n_-]+$/.test(trimmed)) {
    return { ok: false, error: 'header is not base64' };
  }
  let decoded;
  try {
    decoded = Buffer.from(trimmed.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  } catch (err) {
    return { ok: false, error: `base64 decode failed: ${err.message}` };
  }
  try {
    const parsed = JSON.parse(decoded);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'decoded payload is not a JSON object' };
    }
    return { ok: true, value: parsed };
  } catch (err) {
    return { ok: false, error: `decoded payload is not JSON: ${err.message}` };
  }
}

/**
 * The challenge may live in the header (canonical) or in the body (legacy).
 *
 * The body is parsed independently of the header so that check 13 can always
 * compare the two when both are present — a server that serves a v2 header
 * next to a stale v1 body is exactly the drift we want to catch.
 */
function parseBodyChallenge(bodyText) {
  if (!bodyText) return null;
  try {
    const parsed = JSON.parse(bodyText);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.accepts) return parsed;
  } catch {
    /* not JSON, or not a challenge */
  }
  return null;
}

function pickChallenge(headers, bodyText) {
  const headerRaw =
    headers['payment-required'] !== undefined ? headers['payment-required']
      : headers['x-payment-required'];
  const bodyChallenge = parseBodyChallenge(bodyText);
  if (headerRaw) {
    const decoded = decodeChallengeHeader(headerRaw);
    if (decoded.ok) {
      return { source: 'header', challenge: decoded.value, headerRaw, bodyChallenge };
    }
    // Header present but broken: remember why, and let the body be a fallback.
    return {
      source: 'header',
      challenge: bodyChallenge,
      headerRaw,
      bodyChallenge,
      headerError: decoded.error,
    };
  }
  // No header at all: the body may still carry a v2 challenge.
  if (bodyChallenge) {
    return { source: 'body', challenge: bodyChallenge, headerRaw: null, bodyChallenge };
  }
  return { source: 'none', challenge: null, headerRaw: null, bodyChallenge: null, headerError: 'header absent' };
}

/**
 * Pick the accept that represents the "primary" quote: the first EVM accept
 * on the most common chain. Server-side pricing, chains without an EIP-712
 * domain (solana/xrpl) and multi-asset quotes are all legitimate; the
 * scalar checks should look at the quote a payer would actually sign.
 */
function pickPrimaryAccept(accepts) {
  if (!Array.isArray(accepts) || accepts.length === 0) return null;
  const evm = accepts.find(
    (a) => a && typeof a === 'object' && networkNamespace(a.network) === 'eip155',
  );
  return evm || accepts.find((a) => a && typeof a === 'object') || null;
}

/**
 * Run all 14 checks.
 *
 * @param {object} ctx
 *   ctx.status    HTTP status of the paid request
 *   ctx.headers   lower-cased response headers
 *   ctx.body      response body text
 */
function runChecks(ctx) {
  const checks = [];
  const { status, headers, body } = ctx;

  // ---- 1. HTTP 402 ------------------------------------------------------
  if (status === 402) {
    checks.push(result('http_402', 'HTTP status is 402 Payment Required', 'pass', 'critical', `status ${status}`));
  } else if (status === 0) {
    checks.push(result('http_402', 'HTTP status is 402 Payment Required', 'fail', 'critical', `endpoint unreachable: ${ctx.error || 'no response'}`));
  } else {
    checks.push(result('http_402', 'HTTP status is 402 Payment Required', 'fail', 'critical', `got HTTP ${status}`));
  }

  // ---- 2. PAYMENT-REQUIRED header is base64 JSON ------------------------
  const picked = pickChallenge(headers, body);
  const headerPresent = Boolean(picked.headerRaw);
  if (!headerPresent) {
    checks.push(result('payment_required_header', 'PAYMENT-REQUIRED header is base64 JSON', 'fail', 'critical',
      'no PAYMENT-REQUIRED header (nor X-PAYMENT-REQUIRED) in the 402 response'));
  } else if (picked.challenge) {
    checks.push(result('payment_required_header', 'PAYMENT-REQUIRED header is base64 JSON', 'pass', 'critical',
      `decoded ${picked.headerRaw.length} base64 chars from the header`));
  } else {
    checks.push(result('payment_required_header', 'PAYMENT-REQUIRED header is base64 JSON', 'fail', 'critical',
      picked.headerError || 'header could not be decoded'));
  }

  const challenge = picked.challenge || picked.bodyChallenge || null;
  const challengeSource = picked.challenge ? picked.source : (picked.bodyChallenge ? 'body' : 'none');
  if (!challenge) {
    // Everything downstream depends on a challenge; report the rest as skipped.
    const rest = [
      ['x402_version', 'x402Version is 2'],
      ['resource_object', 'resource object is present and complete'],
      ['scheme_exact', 'scheme is "exact"'],
      ['network_caip2', 'network is CAIP-2'],
      ['amount_atomic', 'maxAmountRequired / amount is a valid atomic amount'],
      ['pay_to_address', 'payTo is a valid address'],
      ['asset_address', 'asset is a valid contract address'],
      ['extra_no_forbidden', 'extra contains no forbidden v2 fields'],
      ['bazaar_extension', 'bazaar extension is advertised'],
      ['max_timeout', 'maxTimeoutSeconds is in range'],
      ['header_body_agreement', 'response body agrees with the response header'],
      ['eip712_domain_extra', 'EIP-712 signing domain matches the declared network/asset'],
    ];
    for (const [id, title] of rest) {
      checks.push(result(id, title, 'skip', 'critical', 'no decodable x402 challenge'));
    }
    return { checks, challenge: null, accepts: [], primary: null, challengeSource: 'none' };
  }

  // ---- 3. x402Version == 2 ---------------------------------------------
  const version = challenge.x402Version;
  if (version === 2) {
    checks.push(result('x402_version', 'x402Version is 2', 'pass', 'critical', 'x402Version: 2'));
  } else {
    checks.push(result('x402_version', 'x402Version is 2', 'fail', 'critical',
      `x402Version is ${JSON.stringify(version)} (${challengeSource} challenge)`));
  }

  // ---- 4. resource object ----------------------------------------------
  const resource = challenge.resource;
  const resourceRequired = ['url', 'description', 'mimeType'];
  if (!resource || typeof resource !== 'object' || Array.isArray(resource)) {
    checks.push(result('resource_object', 'resource object is present and complete', 'fail', 'critical',
      'resource is missing or not an object'));
  } else {
    const missing = resourceRequired.filter((k) => {
      const v = resource[k];
      return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
    });
    const urlOk = typeof resource.url === 'string' && /^https?:\/\//i.test(resource.url.trim());
    if (missing.length === 0 && urlOk) {
      checks.push(result('resource_object', 'resource object is present and complete', 'pass', 'critical',
        `url, description, mimeType present`));
    } else {
      const problems = [];
      if (missing.length) problems.push(`missing ${missing.join(', ')}`);
      if (!urlOk) problems.push('resource.url is not an absolute http(s) URL');
      checks.push(result('resource_object', 'resource object is present and complete', 'fail', 'critical', problems.join('; ')));
    }
  }

  const accepts = Array.isArray(challenge.accepts) ? challenge.accepts : [];
  const primary = pickPrimaryAccept(accepts);

  // ---- 5. scheme == exact ----------------------------------------------
  if (!accepts.length) {
    checks.push(result('scheme_exact', 'scheme is "exact"', 'fail', 'critical', 'accepts[] is empty'));
  } else if (!primary) {
    checks.push(result('scheme_exact', 'scheme is "exact"', 'fail', 'critical', 'accepts[] has no usable entry'));
  } else if (primary.scheme === 'exact') {
    checks.push(result('scheme_exact', 'scheme is "exact"', 'pass', 'critical', `scheme: exact`));
  } else {
    checks.push(result('scheme_exact', 'scheme is "exact"', 'fail', 'critical',
      `scheme is ${JSON.stringify(primary.scheme)}`));
  }

  // ---- 6. network is CAIP-2 ---------------------------------------------
  if (!primary) {
    checks.push(result('network_caip2', 'network is CAIP-2', 'fail', 'critical', 'no accept to inspect'));
  } else {
    const net = primary.network;
    if (isCaip2(net)) {
      checks.push(result('network_caip2', 'network is CAIP-2', 'pass', 'critical', `network: ${net}`));
    } else {
      checks.push(result('network_caip2', 'network is CAIP-2', 'fail', 'critical',
        `network is ${JSON.stringify(net)}, not a CAIP-2 identifier (eip155:8453)`));
    }
  }

  // ---- 7. atomic amount -------------------------------------------------
  // v2 renamed maxAmountRequired to amount. Both are accepted on the wire,
  // but the value must be an integer count of atomic units.
  const amountField = primary && primary.amount !== undefined ? 'amount' : 'maxAmountRequired';
  const rawAmount = primary ? primary[amountField] : undefined;
  if (!primary) {
    checks.push(result('amount_atomic', 'maxAmountRequired / amount is a valid atomic amount', 'fail', 'critical', 'no accept to inspect'));
  } else if (rawAmount === undefined || rawAmount === null || rawAmount === '') {
    checks.push(result('amount_atomic', 'maxAmountRequired / amount is a valid atomic amount', 'fail', 'critical',
      `neither amount nor maxAmountRequired is set on the accept`));
  } else if (!isAtomicAmount(rawAmount)) {
    checks.push(result('amount_atomic', 'maxAmountRequired / amount is a valid atomic amount', 'fail', 'critical',
      `${amountField} is ${JSON.stringify(rawAmount)} — atomic units must be an integer, not a decimal`));
  } else if (!amountIsPositive(rawAmount)) {
    checks.push(result('amount_atomic', 'maxAmountRequired / amount is a valid atomic amount', 'fail', 'critical',
      `${amountField} is ${JSON.stringify(rawAmount)} — must be greater than zero`));
  } else {
    checks.push(result('amount_atomic', 'maxAmountRequired / amount is a valid atomic amount', 'pass', 'critical',
      `${amountField}: ${rawAmount}`));
  }

  // ---- 8. payTo ---------------------------------------------------------
  const payTo = primary ? primary.payTo : undefined;
  if (!primary) {
    checks.push(result('pay_to_address', 'payTo is a valid address', 'fail', 'critical', 'no accept to inspect'));
  } else if (payTo === undefined || payTo === null || payTo === '') {
    checks.push(result('pay_to_address', 'payTo is a valid address', 'fail', 'critical', 'payTo is not set'));
  } else {
    const ns = networkNamespace(primary.network);
    if (ns === 'eip155') {
      if (isEvmAddress(payTo)) {
        checks.push(result('pay_to_address', 'payTo is a valid address', 'pass', 'critical', `payTo: ${payTo}`));
      } else {
        checks.push(result('pay_to_address', 'payTo is a valid address', 'fail', 'critical',
          `payTo ${JSON.stringify(payTo)} is not a 20-byte hex EVM address`));
      }
    } else if (ns === 'solana') {
      if (isBase58Address(payTo)) {
        checks.push(result('pay_to_address', 'payTo is a valid address', 'pass', 'critical', `payTo: ${payTo}`));
      } else {
        checks.push(result('pay_to_address', 'payTo is a valid address', 'fail', 'critical',
          `payTo ${JSON.stringify(payTo)} is not a base58 Solana address`));
      }
    } else {
      checks.push(result('pay_to_address', 'payTo is a valid address', 'warn', 'medium',
        `network namespace "${ns}" is not EVM/Solana — payTo ${payTo} could not be validated`));
    }
  }

  // ---- 9. asset ---------------------------------------------------------
  const asset = primary ? primary.asset : undefined;
  if (!primary) {
    checks.push(result('asset_address', 'asset is a valid contract address', 'fail', 'critical', 'no accept to inspect'));
  } else if (asset === undefined || asset === null || asset === '') {
    checks.push(result('asset_address', 'asset is a valid contract address', 'fail', 'critical', 'asset is not set'));
  } else {
    const ns = networkNamespace(primary.network);
    if (ns === 'eip155') {
      if (isEvmAddress(asset)) {
        checks.push(result('asset_address', 'asset is a valid contract address', 'pass', 'critical', `asset: ${asset}`));
      } else {
        checks.push(result('asset_address', 'asset is a valid contract address', 'fail', 'critical',
          `asset ${JSON.stringify(asset)} is not a 20-byte hex EVM address`));
      }
    } else if (ns === 'solana') {
      if (isBase58Address(asset)) {
        checks.push(result('asset_address', 'asset is a valid contract address', 'pass', 'critical', `asset: ${asset}`));
      } else {
        checks.push(result('asset_address', 'asset is a valid contract address', 'fail', 'critical',
          `asset ${JSON.stringify(asset)} is not a base58 Solana mint address`));
      }
    } else {
      checks.push(result('asset_address', 'asset is a valid contract address', 'warn', 'medium',
        `network namespace "${ns}" is not EVM/Solana — asset ${asset} could not be validated`));
    }
  }

  // ---- 10. extra has no forbidden v2 fields ------------------------------
  const extras = accepts
    .filter((a) => a && typeof a === 'object' && a.extra && typeof a.extra === 'object' && !Array.isArray(a.extra))
    .map((a) => a.extra);
  if (!extras.length) {
    checks.push(result('extra_no_forbidden', 'extra contains no forbidden v2 fields', 'pass', 'critical',
      'no extra object on any accept'));
  } else {
    const found = [];
    for (const extra of extras) {
      for (const key of Object.keys(extra)) {
        if (FORBIDDEN_EXTRA_KEYS.includes(key)) found.push(key);
      }
    }
    if (found.length) {
      checks.push(result('extra_no_forbidden', 'extra contains no forbidden v2 fields', 'fail', 'critical',
        `forbidden key(s) inside extra: ${[...new Set(found)].join(', ')}`));
    } else {
      checks.push(result('extra_no_forbidden', 'extra contains no forbidden v2 fields', 'pass', 'critical',
        'extra holds only domain/routing fields'));
    }
  }

  // ---- 11. bazaar extension ---------------------------------------------
  const extensions = challenge.extensions;
  if (!extensions || typeof extensions !== 'object' || Array.isArray(extensions)) {
    // The requirement is conditional on the challenge declaring extensions.
    checks.push(result('bazaar_extension', 'bazaar extension is advertised', 'skip', 'medium',
      'no extensions object on the challenge — bazaar not applicable'));
  } else if (extensions.bazaar && typeof extensions.bazaar === 'object') {
    checks.push(result('bazaar_extension', 'bazaar extension is advertised', 'pass', 'medium',
      'extensions.bazaar present'));
  } else {
    checks.push(result('bazaar_extension', 'bazaar extension is advertised', 'fail', 'medium',
      `extensions present but no bazaar key (found: ${Object.keys(extensions).join(', ') || 'none'})`));
  }

  // ---- 12. maxTimeoutSeconds --------------------------------------------
  if (!primary) {
    checks.push(result('max_timeout', 'maxTimeoutSeconds is in range', 'fail', 'critical', 'no accept to inspect'));
  } else {
    const t = primary.maxTimeoutSeconds;
    if (t === undefined || t === null) {
      checks.push(result('max_timeout', 'maxTimeoutSeconds is in range', 'fail', 'critical',
        'maxTimeoutSeconds is not set'));
    } else if (typeof t !== 'number' || !Number.isFinite(t)) {
      checks.push(result('max_timeout', 'maxTimeoutSeconds is in range', 'fail', 'critical',
        `maxTimeoutSeconds is ${JSON.stringify(t)}, expected a number`));
    } else if (t <= 0) {
      checks.push(result('max_timeout', 'maxTimeoutSeconds is in range', 'fail', 'critical',
        `maxTimeoutSeconds is ${t}, must be greater than 0`));
    } else if (t > 300) {
      checks.push(result('max_timeout', 'maxTimeoutSeconds is in range', 'fail', 'medium',
        `maxTimeoutSeconds is ${t}, above the 300s ceiling`));
    } else {
      checks.push(result('max_timeout', 'maxTimeoutSeconds is in range', 'pass', 'critical',
        `maxTimeoutSeconds: ${t}`));
    }
  }

  // ---- 13. body agrees with the header -----------------------------------
  if (!headerPresent) {
    checks.push(result('header_body_agreement', 'response body agrees with the response header', 'fail', 'medium',
      'no PAYMENT-REQUIRED header to compare against'));
  } else if (!picked.bodyChallenge) {
    checks.push(result('header_body_agreement', 'response body agrees with the response header', 'warn', 'medium',
      'response body is not a JSON x402 challenge — nothing to cross-check'));
  } else {
    const bodyVersion = picked.bodyChallenge.x402Version;
    const bodyAccepts = Array.isArray(picked.bodyChallenge.accepts) ? picked.bodyChallenge.accepts : [];
    const bodyPrimary = pickPrimaryAccept(bodyAccepts);
    const problems = [];
    // A legacy v1 envelope in the body is allowed (v2 servers often keep it for
    // old clients); what must agree is the quote itself. Compare the quote
    // fields after normalising the chain name.
    if (bodyAccepts.length > 0 && !bodyPrimary) {
      problems.push('body challenge carries accepts[] but no usable quote');
    }
    if (bodyPrimary && primary) {
      const bodyNet = normalizeNetwork(bodyPrimary.network);
      const headerNet = normalizeNetwork(primary.network);
      if (bodyNet !== headerNet) {
        problems.push(`body network ${bodyPrimary.network} != header ${primary.network}`);
      }
      const bodyAmount = bodyPrimary.amount !== undefined ? bodyPrimary.amount : bodyPrimary.maxAmountRequired;
      const headerAmount = primary.amount !== undefined ? primary.amount : primary.maxAmountRequired;
      if (bodyAmount !== undefined && headerAmount !== undefined && String(bodyAmount) !== String(headerAmount)) {
        problems.push(`body amount ${bodyAmount} != header ${headerAmount}`);
      }
      const bodyAsset = bodyPrimary.asset ? String(bodyPrimary.asset).toLowerCase() : undefined;
      const headerAsset = primary.asset ? String(primary.asset).toLowerCase() : undefined;
      if (bodyAsset && headerAsset && bodyAsset !== headerAsset) {
        problems.push(`body asset ${bodyPrimary.asset} != header ${primary.asset}`);
      }
      const bodyPayTo = bodyPrimary.payTo ? String(bodyPrimary.payTo).toLowerCase() : undefined;
      const headerPayTo = primary.payTo ? String(primary.payTo).toLowerCase() : undefined;
      if (bodyPayTo && headerPayTo && bodyPayTo !== headerPayTo) {
        problems.push(`body payTo ${bodyPrimary.payTo} != header ${primary.payTo}`);
      }
    }
    if (problems.length === 0) {
      const legacyNote = bodyVersion !== undefined && bodyVersion !== challenge.x402Version
        ? ` (legacy body x402Version ${bodyVersion}; quote fields match)`
        : '';
      checks.push(result('header_body_agreement', 'response body agrees with the response header', 'pass', 'medium',
        `body and header describe the same quote${legacyNote}`));
    } else {
      checks.push(result('header_body_agreement', 'response body agrees with the response header', 'fail', 'medium',
        problems.join('; ')));
    }
  }

  // ---- 14. EIP-712 domain matches the declared network/asset -------------
  // This is a per-accept check: a server that quotes USDC cleanly but adds
  // pricing metadata to a second asset's `extra` breaks every buyer that
  // signs that second quote. Inspecting only the first accept would hide it.
  const evmAccepts = accepts.filter(
    (a) => a && typeof a === 'object' && networkNamespace(a.network) === 'eip155',
  );
  if (!evmAccepts.length) {
    checks.push(result('eip712_domain_extra', 'EIP-712 signing domain matches the declared network/asset',
      primary ? 'skip' : 'fail', 'critical',
      primary
        ? `network namespace "${networkNamespace(primary.network)}" has no EIP-712 token domain`
        : 'no accept to inspect'));
  } else {
    const strayFindings = [];
    const missingDomain = [];
    const mismatchedDomain = [];
    const unknownDomain = [];

    evmAccepts.forEach((a, index) => {
      const extra = (a.extra && typeof a.extra === 'object' && !Array.isArray(a.extra)) ? a.extra : {};
      const extraKeys = Object.keys(extra);
      const allowed = ['name', 'version'];
      const stray = extraKeys.filter((k) => !allowed.includes(k));
      const label = `accepts[${accepts.indexOf(a)}]`;

      if (stray.length) {
        strayFindings.push(`${label} (${a.asset || 'no asset'}) carries keys outside the EIP-712 domain (${allowed.join('+')}): ${stray.join(', ')}`);
        return;
      }
      if (!extra.name || !extra.version) {
        missingDomain.push(`${label} must declare both name and version (got: ${extraKeys.join(', ') || 'nothing'})`);
        return;
      }
      const key = `${normalizeNetwork(a.network)}|${String(a.asset || '').toLowerCase()}`;
      const known = KNOWN_EIP712_DOMAINS[key];
      if (!known) {
        unknownDomain.push(`${label} declares domain ${extra.name} v${extra.version}; no reference domain known for ${key}`);
        return;
      }
      const nameOk = String(extra.name).toLowerCase() === String(known.name).toLowerCase();
      const versionOk = String(extra.version) === String(known.version);
      if (!nameOk || !versionOk) {
        mismatchedDomain.push(`${label} declares ${extra.name} v${extra.version} but ${key} is ${known.name} v${known.version}`);
      }
    });

    if (strayFindings.length) {
      checks.push(result('eip712_domain_extra', 'EIP-712 signing domain matches the declared network/asset',
        'fail', 'critical', strayFindings.join('; ')));
    } else if (missingDomain.length) {
      checks.push(result('eip712_domain_extra', 'EIP-712 signing domain matches the declared network/asset',
        'fail', 'critical', missingDomain.join('; ')));
    } else if (mismatchedDomain.length) {
      checks.push(result('eip712_domain_extra', 'EIP-712 signing domain matches the declared network/asset',
        'fail', 'critical', mismatchedDomain.join('; ')));
    } else if (unknownDomain.length) {
      checks.push(result('eip712_domain_extra', 'EIP-712 signing domain matches the declared network/asset',
        'warn', 'medium', unknownDomain.join('; ')));
    } else {
      checks.push(result('eip712_domain_extra', 'EIP-712 signing domain matches the declared network/asset',
        'pass', 'critical', `EIP-712 domain verified on ${evmAccepts.length} EVM accept(s)`));
    }
  }

  return { checks, challenge, accepts, primary, challengeSource };
}

/** Highest severity among non-passing checks. */
function worstSeverity(checks) {
  let worst = null;
  for (const c of checks) {
    if (c.status === 'pass' || c.status === 'skip') continue;
    if (worst === null || SEVERITY_RANK[c.severity] > SEVERITY_RANK[worst]) worst = c.severity;
  }
  return worst;
}

module.exports = { runChecks, worstSeverity, pickPrimaryAccept, decodeChallengeHeader, pickChallenge, SEVERITY_RANK };
