#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""x402check.py — zero-dependency conformance checker for x402 v2 endpoints.

The 14 check ids and their pass/fail logic are a direct port of the scorer
behind our public x402 index (GET /x402-index.json -> methodology.check_scale),
the same scale that produced the 108-row index snapshot. Nothing is invented
here: every check below exists in that scorer with the same name and the same
predicate.

  #   id                       what it verifies
  1   payload_captured         402 + a parseable challenge payload
  2   accepts_present          accepts[] non-empty
  3   payto_recoverable        a payTo address can be recovered from any entry
  4   payto_conformant         payTo sits at the canonical accepts[0].payTo
  5   payto_shape              payTo is a well-formed address for the chain
  6   price_present            an atomic price is declared
  7   price_sane               price is a positive integer in a sane range
  8   asset_declared           token/asset address declared and well-formed
  9   network_caip2            network resolves to CAIP-2
  10  scheme_declared          payment scheme declared
  11  transport_https          endpoint is served over HTTPS
  12  x402_version_current     x402Version == 2
  13  eip712_domain_extra      every EVM entry carries extra.name/version
                               (N/A -> excluded from the total, like the index)
  14  version_channel_coherent v2 envelope arrives in PAYMENT-REQUIRED header

Usage
-----
    python x402check.py https://api.example.com/v1/thing
    python x402check.py https://api.example.com/v1/thing --method POST
    python x402check.py https://api.example.com/v1/thing --sarif out.sarif
    python x402check.py https://api.example.com/v1/thing --fail-on medium

Exit code: 0 = pass under --fail-on, 1 = failure, 2 = bad usage.
Requires Python 3.8+ and the standard library only. MIT licensed.
"""
from __future__ import annotations

import argparse
import base64
import json
import re
import socket
import ssl
import sys
import time
import urllib.error
import urllib.request

__version__ = "1.0.0"
UA = "x402-conformance/1.0 (+https://github.com/oleenwang/x402-conformance)"
TIMEOUT = 20
MAX_ATTEMPTS = 2          # hard cap: never more than 2 requests per endpoint
RETRY_GAP = 2.0
AUDIT_URL = "https://47.85.56.25.sslip.io/v1/audit/endpoint"
TOOL_URI = "https://github.com/oleenwang/x402-conformance"

CHECK_ORDER = [
    "payload_captured",
    "accepts_present",
    "payto_recoverable",
    "payto_conformant",
    "payto_shape",
    "price_present",
    "price_sane",
    "asset_declared",
    "network_caip2",
    "scheme_declared",
    "transport_https",
    "x402_version_current",
    "eip712_domain_extra",
    "version_channel_coherent",
]

CHECK_DOC = {
    "payload_captured": "Endpoint answers 402 with a decodable payment challenge.",
    "accepts_present": "The challenge carries a non-empty accepts[] array.",
    "payto_recoverable": "A payTo address can be recovered from the challenge.",
    "payto_conformant": "payTo sits at the canonical accepts[0].payTo key.",
    "payto_shape": "payTo is a well-formed address for the declared chain.",
    "price_present": "An atomic price (amount or maxAmountRequired) is declared.",
    "price_sane": "The atomic price is a positive integer within a sane range.",
    "asset_declared": "A well-formed token/asset address is declared.",
    "network_caip2": "network resolves to a CAIP-2 identifier (known aliases are mapped).",
    "scheme_declared": "A payment scheme is declared on accepts[0].",
    "transport_https": "The endpoint is served over HTTPS.",
    "x402_version_current": "The challenge declares x402Version 2.",
    "eip712_domain_extra": "Every EVM accepts entry carries extra.name and extra.version.",
    "version_channel_coherent": "A v2 envelope is delivered in the PAYMENT-REQUIRED header.",
}

# Grading mirrors the public index exactly: failures only in the "non-core"
# set make a B (medium); anything else makes a C (critical).
NON_CORE_CHECKS = {"payto_shape", "network_caip2", "x402_version_current"}
MEDIUM_CHECKS = set(NON_CORE_CHECKS)

CAIP2_RE = re.compile(r"^([a-z0-9-]+):([A-Za-z0-9._%-]+)$")
ADDR_RE = re.compile(r"^0x[0-9a-fA-F]{40}$")
B58_RE = re.compile(r"^[1-9A-HJ-NP-Za-km-z]{32,44}$")

NETWORK_ALIASES = {
    "base": "eip155:8453",
    "base-mainnet": "eip155:8453",
    "base mainnet": "eip155:8453",
    "ethereum": "eip155:1",
    "eth": "eip155:1",
    "mainnet": "eip155:1",
    "polygon": "eip155:137",
    "arbitrum": "eip155:42161",
    "arbitrum-one": "eip155:42161",
    "avalanche": "eip155:43114",
    "optimism": "eip155:10",
    "solana": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
    "solana-mainnet": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
}

_CTX = ssl.create_default_context()
_CTX.check_hostname = False
_CTX.verify_mode = ssl.CERT_NONE


# --------------------------------------------------------------------- probe
def _one_request(url, method):
    started = time.time()
    headers = {"User-Agent": UA, "Accept": "application/json"}
    data = None
    if method == "POST":
        headers["Content-Type"] = "application/json"
        data = b"{}"
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT, context=_CTX) as resp:
            status = resp.status
            hdrs = {k.lower(): v for k, v in resp.headers.items()}
            raw = resp.read(131072)
            final = resp.geturl()
    except urllib.error.HTTPError as exc:
        status = exc.code
        hdrs = {k.lower(): v for k, v in (exc.headers or {}).items()}
        try:
            raw = exc.read(131072)
        except Exception:
            raw = b""
        final = url
    except (socket.timeout, TimeoutError):
        return {"ok": False, "error": "timeout", "elapsed": round(time.time() - started, 3)}
    except urllib.error.URLError as exc:
        return {"ok": False, "error": "%s: %s" % (type(exc.reason).__name__, exc.reason),
                "elapsed": round(time.time() - started, 3)}
    except Exception as exc:
        return {"ok": False, "error": "%s: %s" % (type(exc).__name__, exc),
                "elapsed": round(time.time() - started, 3)}
    return {"ok": True, "status": status, "headers": hdrs,
            "body": raw.decode("utf-8", "replace")[:20000], "bytes": len(raw),
            "final_url": final, "elapsed": round(time.time() - started, 3)}


def _b64_json(value):
    if not value:
        return None
    try:
        text = base64.b64decode(value + "=" * (-len(value) % 4), validate=False).decode("utf-8", "replace")
        doc = json.loads(text)
    except Exception:
        return None
    return doc if isinstance(doc, dict) else None


def _json_obj(text):
    text = (text or "").strip()
    if not text:
        return None
    try:
        doc = json.loads(text)
    except Exception:
        return None
    return doc if isinstance(doc, dict) else None


def _has_challenge(obs):
    if not obs.get("ok") or obs.get("status") != 402:
        return False
    headers = obs.get("headers") or {}
    if _b64_json(headers.get("payment-required") or headers.get("x-payment-required")):
        return True
    return _json_obj(obs.get("body")) is not None


def probe(url, method="auto", attempts_log=None):
    """One (or at most two) unpaid request(s). Never signs, never pays."""
    if method == "auto":
        obs = _one_request(url, "GET")
        if attempts_log is not None:
            attempts_log.append({"method": "GET", "status": obs.get("status"), "ok": obs.get("ok")})
        if _has_challenge(obs) or not obs.get("ok"):
            return obs, "GET"
        if obs.get("status") in (404, 405, 415, 422) or obs.get("status") < 400:
            obs2 = _one_request(url, "POST")
            if attempts_log is not None:
                attempts_log.append({"method": "POST", "status": obs2.get("status"), "ok": obs2.get("ok")})
            time.sleep(RETRY_GAP)
            return obs2, "POST"
        return obs, "GET"
    used = 0
    last = None
    while used < MAX_ATTEMPTS:
        used += 1
        last = _one_request(url, method)
        if attempts_log is not None:
            attempts_log.append({"method": method, "status": last.get("status"), "ok": last.get("ok")})
        if last.get("ok") and last.get("status", 0) < 500:
            break
        if used < MAX_ATTEMPTS:
            time.sleep(RETRY_GAP)
    return last, method


# -------------------------------------------------------------------- checks
def _evm(value):
    return isinstance(value, str) and bool(ADDR_RE.match(value))


def _b58(value):
    return isinstance(value, str) and bool(B58_RE.match(value))


def _resolve_network(value):
    if isinstance(value, dict):
        for k in ("caip2", "caip_2", "id"):
            if isinstance(value.get(k), str):
                res = _resolve_network(value[k])
                if res:
                    return res
        return None
    if not isinstance(value, str):
        return None
    raw = value.strip()
    if CAIP2_RE.match(raw):
        return raw
    return NETWORK_ALIASES.get(raw.lower())


def _price_ok(value):
    if value is None or isinstance(value, bool):
        return False, "missing"
    try:
        amount = int(str(value))
    except (TypeError, ValueError):
        return False, "not an integer: %r" % (value,)
    if amount <= 0:
        return False, "not positive: %d" % amount
    if amount > 10 ** 12:
        return False, "out of sane range: %d" % amount
    return True, "%d atomic units" % amount


def evaluate(url, obs, method):
    checks = {name: {"ok": None, "detail": "not evaluated"} for name in CHECK_ORDER}

    def mark(name, ok, detail):
        checks[name] = {"ok": ok, "detail": detail}

    if not obs.get("ok") or obs.get("status", 0) >= 500:
        why = obs.get("error") or "HTTP %s" % obs.get("status")
        return {"url": url, "method": method, "http_status": obs.get("status"),
                "status": "unreachable", "error": why, "checks": checks,
                "failed": [], "passed": 0, "total": 0, "grade": "unknown",
                "severity": "critical", "elapsed": obs.get("elapsed"),
                "challenge_summary": None}

    http_status = obs.get("status")
    headers = obs.get("headers") or {}
    body_doc = _json_obj(obs.get("body"))
    pr_raw = headers.get("payment-required") or headers.get("x-payment-required")
    header_doc = _b64_json(pr_raw)
    challenge = header_doc if isinstance(header_doc, dict) else (body_doc if http_status == 402 else None)
    challenge = challenge or {}

    mark("payload_captured", http_status == 402 and bool(challenge),
         "status=%s, payload=%s" % (http_status, "yes" if challenge else "no"))

    accepts = challenge.get("accepts")
    has_accepts = isinstance(accepts, list) and len(accepts) > 0
    mark("accepts_present", has_accepts,
         "accepts len=%d" % (len(accepts) if isinstance(accepts, list) else 0))
    a0 = accepts[0] if has_accepts and isinstance(accepts[0], dict) else {}

    pay_tos = [a.get("payTo") for a in accepts if isinstance(a, dict)] if has_accepts else []
    recoverable = next((p for p in pay_tos if isinstance(p, str) and p.strip()), None)
    mark("payto_recoverable", recoverable is not None, "recovered=%r" % (recoverable,))
    mark("payto_conformant", isinstance(a0.get("payTo"), str) and bool(a0["payTo"].strip()),
         "accepts[0].payTo=%r" % (a0.get("payTo"),))

    network = _resolve_network(a0.get("network"))
    is_solana = bool(network and network.startswith("solana:"))
    pay_to = a0.get("payTo")
    mark("payto_shape", _b58(pay_to) if is_solana else _evm(pay_to), "payTo=%r" % (pay_to,))

    price_value = a0.get("amount") if a0.get("amount") is not None else a0.get("maxAmountRequired")
    mark("price_present", price_value not in (None, ""), "price=%r" % (price_value,))
    ok, why = _price_ok(price_value)
    mark("price_sane", ok, why)

    asset = a0.get("asset")
    mark("asset_declared",
         (bool(asset.strip()) if isinstance(asset, str) else bool(asset))
         and (_b58(asset) if is_solana else _evm(asset)),
         "asset=%r" % (asset,))
    mark("network_caip2", network is not None,
         "network=%r -> %r" % (a0.get("network"), network))
    scheme = a0.get("scheme")
    mark("scheme_declared", isinstance(scheme, str) and bool(scheme.strip()), "scheme=%r" % (scheme,))
    mark("transport_https", str(url).lower().startswith("https://"), url)

    version = challenge.get("x402Version")
    mark("x402_version_current", str(version).strip() == "2", "x402Version=%r" % (version,))

    evm_entries = []
    if has_accepts:
        for a in accepts:
            if not isinstance(a, dict):
                continue
            net = _resolve_network(a.get("network"))
            if net and net.startswith("eip155:"):
                evm_entries.append(a)
    if evm_entries:
        bad = []
        for i, a in enumerate(evm_entries):
            extra = a.get("extra")
            if not (isinstance(extra, dict)
                    and isinstance(extra.get("name"), str) and extra.get("name").strip()
                    and isinstance(extra.get("version"), str) and extra.get("version").strip()):
                bad.append({"index": i, "extra": extra})
        mark("eip712_domain_extra", not bad,
             "%d EVM entries, %d missing extra.name/version" % (len(evm_entries), len(bad))
             + (" e.g. %r" % (bad[0]["extra"],) if bad else ""))
    else:
        mark("eip712_domain_extra", None, "no EVM accepts entry (not applicable)")

    header_version = (header_doc or {}).get("x402Version")
    if header_doc is None:
        mark("version_channel_coherent", False, "no decodable PAYMENT-REQUIRED header")
    else:
        mark("version_channel_coherent", str(header_version).strip() == "2",
             "header carries x402Version=%r" % (header_version,))

    applicable = [n for n in CHECK_ORDER if checks[n]["ok"] is not None]
    failed = [n for n in applicable if not checks[n]["ok"]]

    if not checks["payload_captured"]["ok"]:
        state = "offline" if (http_status and http_status >= 400) else "degraded"
        snippet = (obs.get("body") or "").strip().replace("\n", " ")[:160]
        return {"url": url, "method": method, "http_status": http_status,
                "status": state, "grade": "unknown", "passed": 0, "total": 0,
                "failed": [], "checks": checks,
                "error": "HTTP %s, no 402 challenge: %s" % (http_status, snippet),
                "severity": "critical", "elapsed": obs.get("elapsed"),
                "challenge_summary": None}

    total = len(applicable)
    passed = total - len(failed)
    # Grade letters follow the public index exactly.
    if not failed:
        grade = "A"
    elif set(failed) <= NON_CORE_CHECKS:
        grade = "B"
    else:
        grade = "C"
    # Severity is derived from the grade: B -> medium, C -> critical.
    if not failed:
        severity = "pass"
    elif grade == "B":
        severity = "medium"
    else:
        severity = "critical"

    return {"url": url, "method": method, "http_status": http_status, "status": "online",
            "grade": grade, "passed": passed, "total": total, "failed": failed,
            "checks": checks, "severity": severity, "elapsed": obs.get("elapsed"),
            "challenge_summary": {
                "x402Version": version,
                "header_x402Version": header_version,
                "accepts_len": len(accepts) if isinstance(accepts, list) else 0,
                "network": a0.get("network"),
                "amount": a0.get("amount"),
                "scheme": scheme,
            }}


# ------------------------------------------------------------------ outputs
def cta_line(result):
    n = len(result.get("failed") or [])
    if result.get("status") != "online" or n == 0:
        return ""
    return ("%d check%s failed. Want the exact fix for each one? "
            "Full audit report, $49 -> POST %s" % (n, "" if n == 1 else "s", AUDIT_URL))


def render_text(result):
    lines = []
    lines.append("x402 conformance  %s  [%s]" % (result["url"], result["method"]))
    if result["status"] == "unreachable":
        lines.append("UNREACHABLE: %s" % result.get("error"))
    elif result["grade"] == "unknown":
        lines.append("NO CHALLENGE: %s" % result.get("error"))
    else:
        lines.append("HTTP %s  grade %s  %d/%d checks passed  severity %s"
                     % (result.get("http_status"), result["grade"], result["passed"],
                        result["total"], result["severity"]))
    lines.append("")
    for i, name in enumerate(CHECK_ORDER, 1):
        c = result["checks"].get(name) or {}
        ok = c.get("ok")
        mark = "PASS" if ok is True else ("FAIL" if ok is False else "N/A ")
        lines.append("  %2d  %-24s %s  %s" % (i, name, mark, c.get("detail", "")))
    cta = cta_line(result)
    if cta:
        lines.append("")
        lines.append(cta)
    return "\n".join(lines)


def render_markdown(result):
    lines = []
    if result["status"] == "online":
        lines.append("## x402 conformance: %d/%d checks passed (grade %s)" % (
            result["passed"], result["total"], result["grade"]))
    else:
        lines.append("## x402 conformance: no payment challenge captured")
    lines.append("")
    lines.append("- **Endpoint:** `%s` (%s)" % (result["url"], result["method"]))
    if result.get("http_status"):
        lines.append("- **HTTP status:** `%s`" % result["http_status"])
    lines.append("- **Verdict:** %s" % result.get("severity"))
    if result.get("error"):
        lines.append("- **Error:** %s" % result["error"])
    lines.append("")
    lines.append("| # | check | result | detail |")
    lines.append("|---|---|---|---|")
    for i, name in enumerate(CHECK_ORDER, 1):
        c = result["checks"].get(name) or {}
        ok = c.get("ok")
        mark = "pass" if ok is True else ("**fail**" if ok is False else "n/a")
        detail = str(c.get("detail", "")).replace("|", "\\|").replace("\n", " ")[:200]
        lines.append("| %d | `%s` | %s | %s |" % (i, name, mark, detail))
    cta = cta_line(result)
    if cta:
        lines.append("")
        lines.append(cta)
    return "\n".join(lines) + "\n"


def build_sarif(result):
    """SARIF 2.1.0 so GitHub Code Scanning can ingest the result directly."""
    rules = []
    for name in CHECK_ORDER:
        level = "warning" if name in MEDIUM_CHECKS else "error"
        rules.append({
            "id": "x402/" + name,
            "name": "x402_" + name,
            "shortDescription": {"text": CHECK_DOC[name]},
            "fullDescription": {"text": CHECK_DOC[name] + " (x402 v2 conformance check '" + name + "')"},
            "helpUri": TOOL_URI + "#the-14-checks",
            "defaultConfiguration": {"level": level},
            "properties": {"tags": ["x402", "conformance", "payment-protocol"]},
        })

    results = []
    for name in CHECK_ORDER:
        c = result["checks"].get(name) or {}
        if c.get("ok") is not False:
            continue
        level = "warning" if name in MEDIUM_CHECKS else "error"
        results.append({
            "ruleId": "x402/" + name,
            "level": level,
            "message": {"text": "x402/%s failed: %s (%s)" % (name, CHECK_DOC[name], c.get("detail", ""))},
            "locations": [{
                "physicalLocation": {
                    "artifactLocation": {"uri": result["url"]},
                    "region": {"startLine": 1},
                }
            }],
            "partialFingerprints": {"x402Check/v1": "%s:%s" % (result["url"], name)},
            "properties": {"check": name, "detail": str(c.get("detail", ""))[:500],
                           "grade": result.get("grade"), "httpStatus": result.get("http_status")},
        })
    if result["status"] == "unreachable" or result["grade"] == "unknown":
        results.append({
            "ruleId": "x402/payload_captured",
            "level": "error",
            "message": {"text": "x402/payload_captured failed: %s" % (result.get("error") or "no challenge")},
            "locations": [{
                "physicalLocation": {
                    "artifactLocation": {"uri": result["url"]},
                    "region": {"startLine": 1},
                }
            }],
            "properties": {"check": "payload_captured", "grade": result.get("grade")},
        })

    invocation = {
        "executionSuccessful": result["status"] == "online",
        "commandLine": "x402check.py %s" % result["url"],
        "properties": {"grade": result.get("grade"), "passed": result.get("passed"),
                       "total": result.get("total"), "severity": result.get("severity")},
    }
    if result.get("error"):
        invocation["toolExecutionNotifications"] = [{
            "level": "error",
            "message": {"text": result["error"]},
            "descriptor": {"id": "x402/probe"},
        }]

    return {
        "$schema": "https://json.schemastore.org/sarif-2.1.0.json",
        "version": "2.1.0",
        "runs": [{
            "tool": {
                "driver": {
                    "name": "x402-conformance",
                    "version": __version__,
                    "semanticVersion": __version__,
                    "informationUri": TOOL_URI,
                    "rules": rules,
                }
            },
            "invocations": [invocation],
            "results": results,
            "properties": {
                "endpoint": result["url"],
                "method": result["method"],
                "grade": result.get("grade"),
                "passed": result.get("passed"),
                "total": result.get("total"),
                "failedChecks": result.get("failed", []),
            },
        }],
    }


# --------------------------------------------------------------------- main
def main(argv=None):
    ap = argparse.ArgumentParser(
        prog="x402check.py",
        description="Zero-dependency x402 v2 conformance checker (14 checks, SARIF output).")
    ap.add_argument("url", help="x402 endpoint URL to probe (unpaid request)")
    ap.add_argument("--method", default="auto", choices=["auto", "GET", "POST", "PUT", "HEAD"],
                    help="HTTP method; 'auto' tries GET then POST (default: auto)")
    ap.add_argument("--fail-on", default="critical", choices=["critical", "medium", "any"],
                    help="exit 1 when at least this severity is found (default: critical)")
    ap.add_argument("--sarif", metavar="PATH", help="write SARIF 2.1.0 report to PATH")
    ap.add_argument("--markdown", metavar="PATH", help="write a Markdown summary to PATH")
    ap.add_argument("--json", metavar="PATH", help="write the raw result as JSON to PATH")
    ap.add_argument("--summary-file", metavar="PATH",
                    help="append the Markdown summary to PATH (e.g. $GITHUB_STEP_SUMMARY)")
    ap.add_argument("--version", action="version", version="x402check " + __version__)
    args = ap.parse_args(argv)

    url = args.url.strip()
    if not url.startswith(("http://", "https://")):
        ap.error("url must start with http:// or https://")

    attempts = []
    obs, used_method = probe(url, args.method, attempts)
    result = evaluate(url, obs, used_method)
    result["requests_sent"] = len(attempts)

    print(render_text(result))

    md = render_markdown(result)
    if args.markdown:
        with open(args.markdown, "w", encoding="utf-8") as fh:
            fh.write(md)
    if args.summary_file:
        with open(args.summary_file, "a", encoding="utf-8") as fh:
            fh.write(md)
    if args.sarif:
        with open(args.sarif, "w", encoding="utf-8") as fh:
            json.dump(build_sarif(result), fh, indent=2)
            fh.write("\n")
    if args.json:
        with open(args.json, "w", encoding="utf-8") as fh:
            json.dump(result, fh, indent=2, default=str)
            fh.write("\n")

    failed = result.get("failed") or []
    if result["status"] != "online":
        blocking = True
    elif not failed:
        blocking = False
    elif args.fail_on == "any":
        blocking = True
    elif args.fail_on == "medium":
        blocking = result.get("severity") in ("medium", "critical")
    else:  # critical
        blocking = result.get("severity") == "critical"
    return 1 if blocking else 0


if __name__ == "__main__":
    sys.exit(main())
