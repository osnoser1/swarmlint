---
package: swarmready-tools
bump: minor
section: Added
---

- Classify ignored paths in `swarmready worktree inventory` with `--ignored-disposable`, `--ignored-copied-config` and `--ignored-evidence`. Set `--unknown-ignored-bytes` to allow a combined size for unmatched files. Evidence keeps the checkout until the store can verify its export.
