---
package: swarmready-tools
bump: minor
section: Added
---

- Add Step 7 removal primitives (`remove.ts`, B14 post-Git mountinfo diff #6, F29 7.3 ordering, B13 post-failure classification, F19 batch halt without `LOCK_UN`), Advisory Cache v1 (`advisory.ts`, `WL-invalid-advisory-cache`), F31 zombie/grace handling in `superviseMutator`, `gateVerdicts()` active-selection guard, and portable `kill -s KILL -- -<pgid>` (#571; Part of #424).
