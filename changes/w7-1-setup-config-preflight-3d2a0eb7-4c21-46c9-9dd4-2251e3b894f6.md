---
package: swarmready-tools
bump: minor
section: Added
---

- Add strict worktree setup config schema/loader (`setup-config.ts`) and zero-write preflight verifier (`setup-preflight.ts`) with explicit copy/merge policies, exclusion overlap checks, verified common-dir fallback, primary refusal, source symlink boundary checks, and `/tmp`/`tmpfs` target refusal (Part of #425, Part of #409).
