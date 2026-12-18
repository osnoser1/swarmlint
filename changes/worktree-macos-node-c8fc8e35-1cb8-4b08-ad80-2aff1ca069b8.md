---
package: swarmready-tools
bump: patch
section: Fixed
---

- Run `swarmready worktree` commands with Node on macOS. The native macOS binary's process supervisor needs `/proc` and `/dev/shm`, so its `worktree inventory` failed closed with `WORKTREE_DISCOVERY`. The native build now runs `worktree` only on Linux.
