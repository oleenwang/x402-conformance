# Examples

Two ready-to-copy workflows.

| file | what it does |
| --- | --- |
| [`01-single-endpoint.yml`](01-single-endpoint.yml) | The minimal install: one endpoint, one `uses:` line, fails the build on a critical finding. |
| [`02-pr-gate-with-sarif.yml`](02-pr-gate-with-sarif.yml) | Checks every paid route, treats medium findings as blocking, and uploads SARIF to GitHub Code Scanning. |

Copy either file into your own `.github/workflows/` and replace the
`endpoint` value with your paid route.
