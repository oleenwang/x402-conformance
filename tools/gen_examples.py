#!/usr/bin/env python3
"""Regenerate examples/ from real captured x402 challenges.

The inputs are two REAL challenge envelopes captured from live public
endpoints during a passive probe round, then redacted (addresses replaced by
deterministic shape-valid placeholders, hostnames removed).  Every address
is replaced by a deterministic placeholder of the *same shape*, so the checker
reproduces the same verdicts offline with no network access.

Usage:  python3 tools/gen_examples.py real_challenges.json
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, REPO)

import x402check  # noqa: E402

EVM_RE = re.compile(r"^0x[0-9a-fA-F]{40}$")
B58_RE = re.compile(r"^[1-9A-HJ-NP-Za-km-z]{32,44}$")


def placeholder(kind: str, seed: str) -> str:
    """A deterministic, shape-valid stand-in for an address."""
    h = hashlib.sha256(seed.encode("utf-8")).hexdigest()
    if kind == "evm":
        return "0x" + h[:40]
    if kind == "b58":
        alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
        return "".join(alphabet[int(h[i:i + 2], 16) % len(alphabet)] for i in range(0, 44, 2))
    return "REDACTED-" + h[:16]


def redact(doc: dict) -> dict:
    """Replace every address in the envelope with a shape-valid placeholder."""
    out = json.loads(json.dumps(doc))
    accepts = out.get("accepts")
    if isinstance(accepts, list):
        for i, a in enumerate(accepts):
            if not isinstance(a, dict):
                continue
            net = str(a.get("network") or "")
            kind = "b58" if (net.startswith("solana:") or net.startswith("tron:")) else "evm"
            for key in ("payTo", "asset"):
                val = a.get(key)
                if isinstance(val, str) and val:
                    a[key] = placeholder(kind, "%s|%s|%s" % (i, key, val))
            # operator-identifying extras
            extra = a.get("extra")
            if isinstance(extra, dict):
                for key in ("merchantHandle", "quoteId", "vault", "invoiceId",
                            "header", "claim_url", "role", "payment_note"):
                    if key in extra:
                        extra[key] = placeholder("id", "extra|%s|%s" % (i, key))
    res = out.get("resource")
    if isinstance(res, dict):
        url = res.get("url")
        if isinstance(url, str):
            res["url"] = re.sub(r"^https?://[^/]+", "https://api.example.com", url)
        for key in ("description", "serviceName"):
            if isinstance(res.get(key), str) and res[key]:
                res[key] = "Sample service %d." % (len(res[key]) % 97)
        # strip any remaining third-party hostnames (iconUrl, docsUrl, ...)
        for key in list(res):
            val = res[key]
            if isinstance(val, str) and val.startswith(("http://", "https://")):
                res[key] = re.sub(r"^https?://[^/]+", "https://api.example.com", val)
    out.pop("extensions", None)
    return out


def build_obs(challenge: dict):
    """Wrap a decoded envelope into the observation shape evaluate() expects."""
    raw = json.dumps(challenge).encode("utf-8")
    b64 = base64.b64encode(raw).decode("ascii")
    return {
        "ok": True,
        "status": 402,
        "headers": {"payment-required": b64},
        "body": "",
        "bytes": len(raw),
        "elapsed": 0.0,
    }


def main() -> int:
    src = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, "real_challenges.json")
    captured = json.load(open(src, encoding="utf-8"))
    ex = os.path.join(REPO, "examples")
    os.makedirs(ex, exist_ok=True)

    jobs = [
        ("sample-1", "challenge.json", "challenge.sarif", None),
        ("sample-2", "failing-challenge.json", "failing.sarif", "failing-summary.md"),
    ]
    for host, json_name, sarif_name, md_name in jobs:
        entry = captured[host]
        clean = redact(entry["challenge"])
        with open(os.path.join(ex, json_name), "w", encoding="utf-8") as fh:
            json.dump(clean, fh, indent=2)
            fh.write("\n")

        obs = build_obs(clean)
        url = re.sub(r"^https?://[^/]+", "https://api.example.com", entry["url"])
        result = x402check.evaluate(url, obs, entry["method"])
        with open(os.path.join(ex, sarif_name), "w", encoding="utf-8") as fh:
            json.dump(x402check.build_sarif(result), fh, indent=2)
            fh.write("\n")
        if md_name:
            with open(os.path.join(ex, md_name), "w", encoding="utf-8") as fh:
                fh.write(x402check.render_markdown(result))
        print("%-18s grade=%s %d/%d failed=%s" % (
            host, result.get("grade"), result.get("passed", 0),
            result.get("total", 0), result.get("failed")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
