<!-- x402-conformance-logo -->
<p align="center">
  <img src="https://raw.githubusercontent.com/oleenwang/x402-conformance/main/assets/logo.png" alt="x402 conformance check" width="160">
</p>

# x402-conformance

A zero-dependency conformance checker for **x402 v2** endpoints: one unpaid request, 14 protocol checks, SARIF output for GitHub Code Scanning, and an exit code your CI can gate on.

**Hosted free checker:** https://47.85.56.25.sslip.io/x402-check/ — paste an endpoint URL and get the 14 unpaid checks with fix hints (no signup, no wallet). A paid **x402 Seller Fix Kit** ($9 USDC launch price) with a CLI checker, 20-item checklist, guide and copy-paste 402 fix templates is at https://47.85.56.25.sslip.io/shop/.
**Public reliability monitor:** https://oleenwang.github.io/x402-monitor/ — a scheduled monitor that probes a fixed list of public x402 endpoints with unpaid requests and publishes grades/snapshots (11 of 13 endpoints graded A on the 2026-12-20 14:01Z snapshot). Source: https://github.com/oleenwang/x402-monitor

```yaml
- uses: oleenwang/x402-conformance@v2
  with:
    endpoint: https://their-api.com/v1/thing
    fail-on: critical     # critical | medium | any
```

No `pip install`. No API key. No wallet. The checker never signs or pays anything — it reads the 402 challenge exactly the way a strict x402 v2 client reads it, and tells you which field that client would choke on.

That snippet runs the check on every push. To also get the SARIF report as a Code Scanning alert,
add `permissions: security-events: write` to the job (see [Quick start](#quick-start)); without it
the check still runs and still gates the exit code, only the upload is skipped with a warning.

## Quick start

### As a GitHub Action

```yaml
permissions:
  contents: read
  security-events: write   # only needed for the SARIF upload

jobs:
  x402:
    runs-on: ubuntu-latest
    steps:
      - uses: oleenwang/x402-conformance@v2
        with:
          endpoint: https://their-api.com/v1/thing
          fail-on: critical
```

What the action does:

1. sends **one** unpaid request to `endpoint` (`GET`, or `POST` with `{}` if the route only accepts POST — max 2 requests total),
2. evaluates the 14 checks and prints a table,
3. appends a Markdown summary to `$GITHUB_STEP_SUMMARY`,
4. writes `x402-conformance.sarif` and uploads it to **Security → Code scanning** (set `upload-sarif: false` to skip),
5. exits `1` when the result is at or above `fail-on` (`critical` default; `medium`; `any`).

Outputs: `grade`, `passed`, `total`, `failed-checks`, `severity`, `sarif-file`.

### As a CLI

```bash
python3 x402check.py https://their-api.com/v1/thing
python3 x402check.py --sarif out.sarif https://their-api.com/v1/thing
python3 x402check.py --method POST --fail-on medium --markdown summary.md https://their-api.com/v1/thing
```

Requires Python 3.8+ and nothing else (stdlib: `urllib`, `json`, `base64`, `re`, `ssl`).

Flags: `--method auto|GET|POST|PUT|HEAD`, `--fail-on critical|medium|any`, `--sarif PATH`, `--markdown PATH`, `--json PATH`, `--summary-file PATH` (appends to `$GITHUB_STEP_SUMMARY`).

## The 14 checks

| # | id | what it asserts | grade impact |
|---|---|---|---|
| 1 | `payload_captured` | the endpoint answers `402` with a decodable challenge (header or body) | C / critical |
| 2 | `accepts_present` | `accepts[]` is a non-empty array | C / critical |
| 3 | `payto_recoverable` | a `payTo` address is present on some `accepts` entry | C / critical |
| 4 | `payto_conformant` | it sits at the canonical `accepts[0].payTo` | C / critical |
| 5 | `payto_shape` | `payTo` is a valid address for the chain (`0x` + 40 hex on EVM, base58 on Solana) | B / medium |
| 6 | `price_present` | an atomic price is declared (`amount`, or v1 `maxAmountRequired`) | C / critical |
| 7 | `price_sane` | that price is a positive integer ≤ 10¹² atomic units | C / critical |
| 8 | `asset_declared` | a well-formed token/asset address is declared | C / critical |
| 9 | `network_caip2` | `network` resolves to CAIP-2 (`eip155:8453`, `solana:…`; common aliases like `base` are mapped) | B / medium |
| 10 | `scheme_declared` | a payment scheme is declared on `accepts[0]` | C / critical |
| 11 | `transport_https` | the endpoint is served over HTTPS | C / critical |
| 12 | `x402_version_current` | the challenge declares `x402Version: 2` | B / medium |
| 13 | `eip712_domain_extra` | **every** EVM `accepts` entry carries non-empty `extra.name` and `extra.version` (n/a on non-EVM-only endpoints) | C / critical |
| 14 | `version_channel_coherent` | the v2 envelope arrives in the base64 `PAYMENT-REQUIRED` header | C / critical |

Grading is identical to the public x402 index we run: no failures → **A**; failures only in
{`payto_shape`, `network_caip2`, `x402_version_current`} → **B** (severity `medium`); anything else → **C** (severity `critical`);
no 402 challenge captured → **unknown** (severity `critical`). Check 13 is not applicable when no
`accepts` entry is on an EVM chain, so the denominator is 13 or 14.

Severity drives the exit code and the SARIF level:

- `critical` → SARIF `error`: a strict x402 v2 client cannot pay this endpoint.
- `medium` → SARIF `warning`: a tolerant client may still pay, but the listing is out of spec.
- `any` → exit 1 on any failed check.

## Example output

Real run against an endpoint that passes everything:

```
$ python3 x402check.py https://47.85.56.25.sslip.io/v1/text/extract
x402 conformance  https://47.85.56.25.sslip.io/v1/text/extract  [GET]
HTTP 402  grade A  14/14 checks passed  severity pass

   1  payload_captured         PASS  status=402, payload=yes
   2  accepts_present          PASS  accepts len=1
   3  payto_recoverable        PASS  recovered='0x7D3142475b7f1E59908f44990267bA06aBEB7B8D'
   4  payto_conformant         PASS  accepts[0].payTo='0x7D3142475b7f1E59908f44990267bA06aBEB7B8D'
   5  payto_shape              PASS  payTo='0x7D3142475b7f1E59908f44990267bA06aBEB7B8D'
   6  price_present            PASS  price='20000'
   7  price_sane               PASS  20000 atomic units
   8  asset_declared           PASS  asset='0x833589fCD6eDb6E08f4c7C32D4f71b54bda02913'
   9  network_caip2            PASS  network='eip155:8453' -> 'eip155:8453'
  10  scheme_declared          PASS  scheme='exact'
  11  transport_https          PASS  https://47.85.56.25.sslip.io/v1/text/extract
  12  x402_version_current     PASS  x402Version=2
  13  eip712_domain_extra      PASS  1 EVM entries, 0 missing extra.name/version
  14  version_channel_coherent PASS  header carries x402Version=2
```

A real failure we saw in the field — two of the four `accepts` entries are on an EVM chain
but carry no `extra.name`/`extra.version`, so the EIP-712 signing domain a payer needs does
not exist for them (`examples/failing-challenge.json`, a real captured envelope with the
addresses replaced by shape-valid placeholders):

```
$ python3 x402check.py https://api.example.com/x/dev-wallet/dev/1
x402 conformance  https://api.example.com/x/dev-wallet/dev/1  [GET]
HTTP 402  grade C  13/14 checks passed  severity critical

  13  eip712_domain_extra      FAIL  4 EVM entries, 2 missing extra.name/version e.g. {'assetTransferMethod': 'permit2'}
  ...

1 check failed. Want the exact fix for each one? Full audit report, $49 -> POST https://47.85.56.25.sslip.io/v1/audit/endpoint
```

The full SARIF and Markdown for both are in [`examples/`](examples/):

- `examples/challenge.json` — a redacted real x402 v2 challenge (decoded envelope)
- `examples/challenge.sarif` — its SARIF 2.1.0 output (0 results, grade A)
- `examples/failing-challenge.json`, `examples/failing.sarif`, `examples/failing-summary.md`
- `examples/workflow.yml` — copy-paste workflow file

## Need the fix, not just the verdict?

The checker is free and always will be. If it reports failures and you want to know exactly
what to change in your server and your discovery metadata:

```
POST https://47.85.56.25.sslip.io/v1/audit/endpoint      ($49 per endpoint, x402)
```

## How the checks are defined

The 14 ids and predicates were ported line-by-line from the 14-check scorer behind our
public x402 index (`grade` A/B/C, `passed`/`total`, failed ids) so a result here is directly
comparable with the index. `eip712_domain_extra` is omitted from the denominator when the
endpoint has no EVM route, exactly as the index does.

### `v1` or `v2`?

Use **`v2`** — it is this implementation, and its verdicts match the public index.

`v1` is the earlier Node.js implementation. It still works and still gates your CI, but it
does not always agree with the index: it additionally enforces checks the index does not
score (`extra_no_forbidden`, `bazaar_extension`, `max_timeout`), and it reads
`eip712_domain_extra` strictly — it fails an endpoint whose `extra` carries any key beyond
`name` and `version`, while the index only requires those two to be present and non-empty.
Run against the same 12 recorded responses, the two disagreed on 8, including endpoints the
index grades **A**. On `v2` the same 12 observations produced identical verdicts to the
index, 12 out of 12.

If you already depend on `v1`, nothing breaks — it is untouched and still published.

## Limitations

- The 14 checks inspect the **unpaid challenge only**; they do not validate the EIP-712
  signature flow, settlement, or facilitator behaviour.
- `price_sane` uses the index ceiling (`<= 10**12` atomic units). An 18-decimal token priced
  at 1 whole token (`1e18`) would fail this check.
- One endpoint per run. For a list, call the action once per endpoint or the CLI in a loop.

## License

MIT
