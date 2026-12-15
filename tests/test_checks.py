#!/usr/bin/env python3
"""Offline tests for x402check.evaluate() — no network.

    python3 -m unittest discover -s tests -v
"""
import base64
import json
import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import x402check  # noqa: E402

ADDR = "0x7D3142475b7f1E59908f44990267bA06aBEB7B8D"
ASSET = "0x833589fCD6eDb6E08f4c7C32D4f71b54bda02913"
URL = "https://api.example.com/v1/thing"


def envelope(**over):
    doc = {
        "x402Version": 2,
        "resource": {"url": URL, "description": "d", "mimeType": "application/json"},
        "accepts": [{"scheme": "exact", "network": "eip155:8453", "amount": "20000",
                     "asset": ASSET, "payTo": ADDR, "maxTimeoutSeconds": 60,
                     "extra": {"name": "USD Coin", "version": "2"}}],
    }
    doc.update(over)
    return doc


def obs_from(doc, status=402):
    body = json.dumps(doc)
    hdr = base64.b64encode(body.encode()).decode()
    return {"ok": True, "status": status, "headers": {"payment-required": hdr},
            "body": body, "elapsed": 0.01}


class TestEvaluate(unittest.TestCase):
    def run_case(self, doc, url=URL, status=402):
        return x402check.evaluate(url, obs_from(doc, status), "POST")

    def test_clean(self):
        r = self.run_case(envelope())
        self.assertEqual((r["grade"], r["passed"], r["total"], r["failed"]), ("A", 14, 14, []))

    def test_missing_eip712_version_is_critical(self):
        doc = envelope()
        doc["accepts"].append({"scheme": "exact", "network": "eip155:137", "amount": "5",
                               "asset": ASSET, "payTo": ADDR,
                               "extra": {"assetTransferMethod": "permit2", "name": "Cloud AUD"}})
        r = self.run_case(doc)
        self.assertEqual(r["failed"], ["eip712_domain_extra"])
        self.assertEqual(r["grade"], "C")
        self.assertEqual(r["severity"], "critical")

    def test_known_alias_resolves(self):
        doc = envelope()
        doc["accepts"][0]["network"] = "base"      # v1 spelling, mapped to eip155:8453
        r = self.run_case(doc)
        self.assertEqual((r["grade"], r["failed"]), ("A", []))

    def test_unmapped_network_is_medium(self):
        doc = envelope()
        doc["accepts"][0]["network"] = "nano"      # not CAIP-2, not a known alias
        r = self.run_case(doc)
        self.assertEqual(r["failed"], ["network_caip2"])
        self.assertEqual(r["grade"], "B")
        self.assertEqual(r["severity"], "medium")

    def test_v1_body_only(self):
        doc = {"x402Version": 1, "accepts": [{"scheme": "exact", "network": "base",
               "maxAmountRequired": "20000", "asset": ASSET, "payTo": ADDR, "extra": None}]}
        obs = {"ok": True, "status": 402, "headers": {}, "body": json.dumps(doc), "elapsed": 0.01}
        r = x402check.evaluate(URL, obs, "GET")
        self.assertEqual(r["grade"], "C")
        self.assertIn("x402_version_current", r["failed"])
        self.assertIn("version_channel_coherent", r["failed"])
        self.assertIn("eip712_domain_extra", r["failed"])

    def test_no_challenge(self):
        obs = {"ok": True, "status": 200, "headers": {}, "body": "{}", "elapsed": 0.01}
        r = x402check.evaluate(URL, obs, "GET")
        self.assertEqual((r["grade"], r["status"], r["total"]), ("unknown", "degraded", 0))
        self.assertEqual(r["severity"], "critical")

    def test_unreachable(self):
        r = x402check.evaluate(URL, {"ok": False, "error": "timeout", "elapsed": 0.01}, "GET")
        self.assertEqual((r["grade"], r["status"]), ("unknown", "unreachable"))

    def test_solana_n_a_excludes_check_13(self):
        doc = {"x402Version": 2, "accepts": [{
            "scheme": "exact", "network": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
            "amount": "1000", "asset": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
            "payTo": "9wFFyRfZBsuAha4YcuxcXLKwMxJR43S7fPfQLusDBzvT", "extra": {"feePayer": "x"}}]}
        r = self.run_case(doc)
        self.assertEqual((r["grade"], r["total"]), ("A", 13))
        self.assertIsNone(r["checks"]["eip712_domain_extra"]["ok"])

    def test_sarif_shape(self):
        doc = envelope()
        doc["accepts"][0]["amount"] = "0"
        r = self.run_case(doc)
        s = x402check.build_sarif(r)
        self.assertEqual(s["version"], "2.1.0")
        self.assertEqual(len(s["runs"][0]["tool"]["driver"]["rules"]), 14)
        self.assertEqual([x["ruleId"] for x in s["runs"][0]["results"]], ["x402/price_sane"])
        self.assertEqual(s["runs"][0]["results"][0]["level"], "error")

    def test_cta_present_on_failure_only(self):
        ok = self.run_case(envelope())
        bad = self.run_case(envelope(x402Version=1))
        self.assertEqual(x402check.cta_line(ok), "")
        self.assertIn("$49", x402check.cta_line(bad))

    def test_plain_http_is_grade_c_critical(self):
        r = self.run_case(envelope(), url="http://api.example.com/v1/thing")
        self.assertEqual(r["failed"], ["transport_https"])
        self.assertEqual((r["grade"], r["severity"]), ("C", "critical"))

    def test_price_ceiling_matches_index(self):
        doc = envelope()
        doc["accepts"][0]["amount"] = "1000000000001"   # > 1e12
        r = self.run_case(doc)
        self.assertEqual(r["failed"], ["price_sane"])

    def test_probe_auto_sends_at_most_two_requests(self):
        calls = []

        def fake(url, method):
            calls.append(method)
            return {"ok": True, "status": 405, "headers": {}, "body": "", "elapsed": 0.0}

        orig = x402check._one_request
        x402check._one_request = fake
        try:
            x402check.probe(URL, "auto")
        finally:
            x402check._one_request = orig
        self.assertEqual(calls, ["GET", "POST"])


class TestExitCodes(unittest.TestCase):
    def _run(self, doc, fail_on):
        import io
        import contextlib

        obs = obs_from(doc)
        orig = x402check.probe
        x402check.probe = lambda url, method, log=None: (obs, "GET")
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                return x402check.main(["--fail-on", fail_on, URL])
        finally:
            x402check.probe = orig

    def test_pass_always_zero(self):
        for mode in ("critical", "medium", "any"):
            self.assertEqual(self._run(envelope(), mode), 0)

    def test_medium_failure(self):
        doc = envelope()
        doc["accepts"][0]["network"] = "nano"   # grade B
        self.assertEqual(self._run(doc, "critical"), 0)
        self.assertEqual(self._run(doc, "medium"), 1)
        self.assertEqual(self._run(doc, "any"), 1)

    def test_critical_failure(self):
        doc = envelope(x402Version=1)           # grade C
        self.assertEqual(self._run(doc, "critical"), 1)


if __name__ == "__main__":
    unittest.main()
