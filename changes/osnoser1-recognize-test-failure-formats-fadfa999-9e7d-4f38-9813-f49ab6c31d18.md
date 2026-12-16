---
package: swarmready
bump: patch
section: Fixed
---

- CI recovery detects failures from colored Vitest output, pytest, node:test spec, and Playwright after a transient signature in the same failed step. Failure markers also veto a retry when they appear in a passing pytest rerun's traceback (`--rerun-show-tracebacks`) or captured output (`-rA` or `-rP`). Terminal control stripping handles long sequences in linear time.
