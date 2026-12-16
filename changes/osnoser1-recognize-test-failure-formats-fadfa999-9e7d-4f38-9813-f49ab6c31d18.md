---
bump: patch
section: Fixed
---

- CI recovery detects failures from colored Vitest output, pytest, node:test spec, and Playwright after a transient signature in the same failed step. Failure markers in tracebacks from passing pytest reruns also veto the retry, including tracebacks shown by `--rerun-show-tracebacks` or captured output displayed by `-rA` or `-rP`.
