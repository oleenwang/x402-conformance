# x402 v2 Conformance Audit

[![CI](https://github.com/oleenwang/x402-conformance/actions/workflows/ci.yml/badge.svg)](https://github.com/oleenwang/x402-conformance/actions/workflows/ci.yml)

A GitHub Action that checks whether an endpoint really speaks **x402 v2**.

Point it at a paid route and it makes one unpaid request, reads the
`402 Payment Required` challenge your server returns, and runs **14
conformance checks** against it. Failures fail your CI.

- No dependencies. Pure Node.js standard library, `node24` runtime.
- Human-readable table in the job log, plus a Markdown summary in the job summary.
- Optional SARIF output for GitHub Code Scanning.
- Runs the same engine locally: `node bin/x402-conformance.js <url>`.

## Install

```yaml
name: x402 conformance audit
on: [push, pull_request]

jobs:
  conformance:
    runs-on: ubuntu-latest
    steps:
      - uses: oleenwang/x402-conformance@v1
        with:
          endpoint: 'https://api.example.com/v1/report'
          method: POST
          body: '{"format":"pdf"}'
```

That is the whole install. One `uses:` line, no setup step, no API key, no
wallet. The action sends one unpaid request per endpoint (at most two when a
`POST` needs a fallback) and never signs or settles a payment.

The install reference is always `oleenwang/x402-conformance@v1`, whatever the
action's display name is. The display name is `x402 v2 Conformance Audit`,
chosen to stay unique among the actions published on GitHub Marketplace.

Two copy-ready workflows are in [`examples/`](examples).

### Inputs

| input | required | default | description |
| --- | --- | --- | --- |
| `endpoint` | yes | — | URL to check. Comma-separated for several endpoints. |
| `method` | no | `POST` | HTTP method for the unpaid request. |
| `body` | no | `''` | JSON request body sent with the unpaid request. |
| `fail-on` | no | `critical` | Severity that fails the job: `critical`, `medium`, `never`. |
| `format` | no | `table` | Report format: `table`, `json`, `sarif`. |
| `timeout` | no | `30` | Per-request timeout, in seconds. |
| `sarif-output` | no | `''` | Path to write the SARIF report to. |

### Outputs

| output | description |
| --- | --- |
| `result` | JSON summary of every check, per endpoint. |
| `verdict` | `pass` \| `warn` \| `fail` per endpoint. |
| `passed` | `true` when every endpoint passes the `fail-on` threshold. |
| `sarif` | Path of the written SARIF file. |

### Several endpoints

```yaml
- uses: oleenwang/x402-conformance@v1
  with:
    endpoint: 'https://api.example.com/v1/a,https://api.example.com/v1/b'
    method: GET
```

Endpoints are checked one at a time, with a one-second gap between them.

### Failing the build

`fail-on` decides how strict the gate is:

- `critical` (default) — only a critical finding fails the job.
- `medium` — critical **and** medium findings fail the job.
- `never` — never fail; report only. Useful while you fix things, or when
  you point the action at a third-party endpoint you do not control.

### SARIF / Code Scanning

```yaml
- uses: oleenwang/x402-conformance@v1
  with:
    endpoint: 'https://api.example.com/v1/report'
    sarif-output: 'x402-conformance.sarif'
    fail-on: never

- uses: github/codeql-action/upload-sarif@v3
  if: always()
  with:
    sarif_file: 'x402-conformance.sarif'
```

## The 14 checks

| # | id | what it means |
| --- | --- | --- |
| 1 | `http_402` | The unpaid request answers `402 Payment Required`. |
| 2 | `payment_required_header` | `PAYMENT-REQUIRED` is present and is base64-encoded JSON. |
| 3 | `x402_version` | The challenge declares `x402Version: 2`. |
| 4 | `resource_object` | `resource` is an object with `url`, `description`, `mimeType`. |
| 5 | `scheme_exact` | The payment scheme is `exact`. |
| 6 | `network_caip2` | The network is a CAIP-2 id (`eip155:8453`, not `base`). |
| 7 | `amount_atomic` | The price is an integer count of atomic units, not a decimal. |
| 8 | `pay_to_address` | `payTo` is a valid address for the chain. |
| 9 | `asset_address` | `asset` is a valid token contract address. |
| 10 | `extra_no_forbidden` | `extra` holds no fields that v2 forbids. |
| 11 | `bazaar_extension` | When the challenge declares `extensions`, the `bazaar` extension is advertised. |
| 12 | `max_timeout` | `maxTimeoutSeconds` is greater than 0 and at most 300. |
| 13 | `header_body_agreement` | The response body and the response header describe the same quote (a legacy v1 envelope is accepted when the price matches). |
| 14 | `eip712_domain_extra` | The EIP-712 signing domain matches the declared network and asset. |

Checks 3–10 and 12 look at the **primary** accept — the first EVM quote, which
is the one a payer would sign. Checks 10 and 14 look at **every** accept: a
server that quotes USDC cleanly but attaches pricing metadata to a second
asset's `extra` breaks every buyer who signs that second quote, and a
per-accept view is the only thing that catches it.

### Severity

| severity | meaning |
| --- | --- |
| `critical` | A buyer cannot pay. Wrong chain, wrong price, wrong domain, no 402. |
| `medium` | A buyer can pay but something is off — a missing `bazaar` extension, a body quoting a different price, an unknown token domain. |

`critical` findings always fail a `critical` threshold. `medium` findings fail
a `medium` threshold.

## How it differs

There is at least one other x402 validator on GitHub
([x402-endpoint-validator](https://github.com/smartflowproai-lang/x402-endpoint-validator)),
which checks reachability, the `/.well-known/x402` manifest, P95 latency and a
paid tier for wash/reputation signals. Its README documents no EIP-712 domain
check, no `maxTimeoutSeconds` range check and no SARIF output. This one goes
after the thing that actually breaks payments:

| | x402-endpoint-validator | this action |
| --- | --- | --- |
| Runtime | Python, Docker container action (`entrypoint.sh`) | pure Node.js, zero dependencies |
| EIP-712 signing domain | not documented | **checked**, per accept |
| `maxTimeoutSeconds` range | not documented | **checked** |
| Body vs header agreement | — | **checked** |
| SARIF for Code Scanning | — | **yes** |
| Runs outside an Action | yes | yes (`bin/x402-conformance.js`) |

The EIP-712 check is the one that matters most in practice: a server can
satisfy every shape check and still ask a payer to sign a domain the token
will reject, and the buyer only finds out after the payment "succeeded".

## Why

A `402` response is not proof that an endpoint is x402 v2. It is easy to serve
a challenge that looks right in a directory listing but breaks a real payer:
the signing domain does not match the token, the price is a decimal instead of
atomic units, the chain is `base` instead of `eip155:8453`, or the response
body quotes a different price than the header. Those failures surface as
"payment succeeded but nothing was delivered" — and the buyer blames your API
instead of fixing the challenge.

This action turns that class of bug into a red build.

## Run it locally

The same engine, no Action needed:

```bash
node bin/x402-conformance.js https://api.example.com/v1/report
node bin/x402-conformance.js --fail-on medium --format json https://api.example.com/v1/report
node bin/x402-conformance.js --sarif out.sarif https://api.example.com/v1/report
```

Exit code `0` = pass, `1` = a finding reached the threshold, `2` = usage error.

`--format json` prints the same payload as the action's `result` output: a
single object when one endpoint was checked, an array when several were. So
`node bin/x402-conformance.js --format json <url> | jq '.verdict'` works, and
so does `steps.conformance.outputs.result | fromJson | .verdict`.

The offline test suite (verifies the checks against captured challenges, no
network needed):

```bash
node test/run-tests.js      # the 14 checks, against captured challenges
node test/smoke-action.js   # the Action entry point, with the runner's INPUT_* env vars
```

The smoke test spins up a local fixture server, invokes `index.js` the way the
runner does (`INPUT_*` env vars, `GITHUB_OUTPUT`, `GITHUB_STEP_SUMMARY`) and
asserts the exit codes, outputs and SARIF file. It never contacts a third-party
host.

## Notes on real-world servers

- The canonical place for the v2 challenge is the `PAYMENT-REQUIRED` header.
  The action prefers the header and falls back to the body, but a body-only
  server will fail check 2 — that is intentional, clients read the header.
- `amount` (v2) and `maxAmountRequired` (v1) are both accepted on the wire.
  The value must be an integer string of atomic units: `"20000"`, never
  `"0.02"`.
- Check 13 compares the **quote** (network, amount, asset, payTo), after
  normalising chain names such as `base` -> `eip155:8453`. A v2 header next to
  a legacy v1 body passes when both describe the same price; it fails only
  when the quote disagrees.
- Non-EVM chains are supported: a `solana:` accept is validated against
  base58 address rules. Chains with no EIP-712 token domain skip check 14
  rather than failing it.

## Get the full audit

This Action tells you which of the 14 checks fail. The same authors offer a $49
endpoint audit — a live request with 10 conformance checks that returns
`PASS` / `MEDIUM` / `CRITICAL` / `UNREACHABLE` with the exact failed checks:

```bash
POST https://47.85.56.25.sslip.io/v1/audit/endpoint
```

The 402 challenge carries the price and recipient, and
[`/.well-known/x402`](https://47.85.56.25.sslip.io/.well-known/x402) lists the
paid resources.

## Repository history

`v1` was first published as a Python prototype (a composite action calling
`x402check.py` with Python 3). The action you install today is the pure
Node.js rewrite; the prototype's source is kept under
[`legacy-python/`](legacy-python) for reference and is not used by the action.

## License

MIT — see [LICENSE](LICENSE).
