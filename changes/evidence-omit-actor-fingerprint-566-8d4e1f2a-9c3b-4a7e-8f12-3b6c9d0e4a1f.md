---
package: swarmready-tools
bump: patch
section: Fixed
---

- Omit `actor` metadata from `put` and `withDurableRun` idempotency fingerprints so retries from a different session or resumed agent run replay the first `CommittedRun` (preserving the first writer's actor) while keeping `source` (`branch`, `HEAD`, `worktree`) fingerprinted; receipts written before this change mismatch once and require a new idempotency key.
