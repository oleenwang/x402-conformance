## x402 conformance: 13/14 checks passed (grade C)

- **Endpoint:** `https://api.example.com/x/dev-wallet/dev/1` (GET)
- **HTTP status:** `402`
- **Verdict:** critical

| # | check | result | detail |
|---|---|---|---|
| 1 | `payload_captured` | pass | status=402, payload=yes |
| 2 | `accepts_present` | pass | accepts len=4 |
| 3 | `payto_recoverable` | pass | recovered='0x3203f75439bbf32f5268641af06b165a0e85a061' |
| 4 | `payto_conformant` | pass | accepts[0].payTo='0x3203f75439bbf32f5268641af06b165a0e85a061' |
| 5 | `payto_shape` | pass | payTo='0x3203f75439bbf32f5268641af06b165a0e85a061' |
| 6 | `price_present` | pass | price='30000' |
| 7 | `price_sane` | pass | 30000 atomic units |
| 8 | `asset_declared` | pass | asset='0x6eb0ec593f41435e15031cfeab112cc24af08ef8' |
| 9 | `network_caip2` | pass | network='eip155:4663' -> 'eip155:4663' |
| 10 | `scheme_declared` | pass | scheme='exact' |
| 11 | `transport_https` | pass | https://api.example.com/x/dev-wallet/dev/1 |
| 12 | `x402_version_current` | pass | x402Version=2 |
| 13 | `eip712_domain_extra` | **fail** | 4 EVM entries, 2 missing extra.name/version e.g. {'assetTransferMethod': 'permit2'} |
| 14 | `version_channel_coherent` | pass | header carries x402Version=2 |

1 check failed. Want the exact fix for each one? Full audit report, $49 -> POST https://47.85.56.25.sslip.io/v1/audit/endpoint
