# examples

| file | what it is |
|---|---|
| `challenge.json` | A real x402 v2 challenge envelope captured from a live endpoint. Every address is replaced by a deterministic placeholder of the same shape (so the verdicts reproduce exactly). |
| `challenge.sarif` | SARIF 2.1.0 produced by the checker for `challenge.json` (grade A, 0 results). |
| `failing-challenge.json` | A real challenge from the field with a genuine defect: 2 of its 4 `accepts` entries are EVM routes whose `extra` carries no `name`/`version`, so the EIP-712 signing domain does not exist for them. Addresses are placeholders of the same shape. |
| `failing.sarif` | SARIF 2.1.0 for `failing-challenge.json` (1 result: `x402/eip712_domain_extra`, level `error`). |
| `failing-summary.md` | Markdown summary for the same failure (the text written to `$GITHUB_STEP_SUMMARY`). |
| `workflow.yml` | A copy-paste workflow file that calls `oleenwang/x402-conformance@v1`. |

`challenge.sarif` and `failing.sarif` are generated offline from the two JSON
samples with the checker's own `evaluate()` and `build_sarif()` — no network is
needed to reproduce them. Regenerate them with:

```bash
python3 tools/gen_examples.py tools/real_challenges.json
```

`tools/real_challenges.json` holds the raw captured envelopes; `tools/gen_examples.py`
redacts them (shape-preserving, deterministic) and writes the JSON + SARIF + Markdown
above. No third-party hostname survives the redaction.
