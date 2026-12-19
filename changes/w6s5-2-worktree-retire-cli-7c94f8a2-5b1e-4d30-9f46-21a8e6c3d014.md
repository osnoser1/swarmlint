---
package: swarmready-tools
bump: minor
section: Added
---

- Wire full Steps 1–7 `swarmready worktree retire` orchestration (`retire-run.ts`, `retire.ts`, `src/tools/worktree.ts`, `contract.ts`) with `WL-bulk-preview`, validation-children-first ordering, advisory cache v1 unfiltered publication, and `WL-*` end-to-end tests (#424; Part of #409).
- Harden Step 7 payload snapshot and `LD_PRELOAD`/`LD_LIBRARY_PATH` rejection, `common` pre-spawn check, strict filter-driver override charset/keys, root `/proc` mount check, `0o7777` advisory cache mode mask, and OSC/C1 CSI stderr sanitization (#661).
