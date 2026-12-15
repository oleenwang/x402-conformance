# examples

| file | what it is |
|---|---|
| `challenge.json` | A real x402 v2 challenge captured from a live endpoint, decoded from the base64 `PAYMENT-REQUIRED` header. `payTo` and `asset` are redacted to valid-format placeholders. |
| `challenge.sarif` | SARIF 2.1.0 produced by the checker for `challenge.json` (grade A, 0 results). |
| `failing-challenge.json` | A real challenge from the field with one defect: the 4th EVM `accepts` entry has `extra.name` but no `extra.version`. Addresses are redacted. |
| `failing.sarif` | SARIF 2.1.0 for `failing-challenge.json` (1 result: `x402/eip712_domain_extra`, level `error`). |
| `failing-summary.md` | Markdown summary for the same failure (the text written to `$GITHUB_STEP_SUMMARY`). |
| `workflow.yml` | A copy-paste workflow file that calls `oleenwang/x402-conformance@v1`. |

`challenge.sarif` and `failing.sarif` are generated offline from the two JSON
samples with the checker's own `evaluate()` and `build_sarif()` — no network is
needed to reproduce them.
