## x402 conformance: 13/14 checks passed (grade C)

- **Endpoint:** `https://api.example.com/v1/chain-telemetry` (POST)
- **HTTP status:** `402`
- **Verdict:** critical

| # | check | result | detail |
|---|---|---|---|
| 1 | `payload_captured` | pass | status=402, payload=yes |
| 2 | `accepts_present` | pass | accepts len=4 |
| 3 | `payto_recoverable` | pass | recovered='0x000000000000000000000000000000000000dEaD' |
| 4 | `payto_conformant` | pass | accepts[0].payTo='0x000000000000000000000000000000000000dEaD' |
| 5 | `payto_shape` | pass | payTo='0x000000000000000000000000000000000000dEaD' |
| 6 | `price_present` | pass | price='5000' |
| 7 | `price_sane` | pass | 5000 atomic units |
| 8 | `asset_declared` | pass | asset='0x000000000000000000000000000000000000bEEF' |
| 9 | `network_caip2` | pass | network='eip155:8453' -> 'eip155:8453' |
| 10 | `scheme_declared` | pass | scheme='exact' |
| 11 | `transport_https` | pass | https://api.example.com/v1/chain-telemetry |
| 12 | `x402_version_current` | pass | x402Version=2 |
| 13 | `eip712_domain_extra` | **fail** | 4 EVM entries, 1 missing extra.name/version e.g. {'assetTransferMethod': 'permit2', 'name': 'Cloud AUD', 'decimals': 8} |
| 14 | `version_channel_coherent` | pass | header carries x402Version=2 |

1 check failed. Want the exact fix for each one? Full audit report, $49 -> POST https://47.85.56.25.sslip.io/v1/audit/endpoint
