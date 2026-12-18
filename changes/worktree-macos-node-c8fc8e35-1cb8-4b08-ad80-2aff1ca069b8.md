---
package: swarmready-tools
bump: patch
section: Fixed
---

- Run `swarmready worktree` commands other than `retire` and `--help` with Node on macOS, never Bun; with the native package installed and no `node` on `PATH` they exit 127. `worktree retire` keeps its own route. The native macOS binary's process supervisor needs `/proc` and `/dev/shm`, so its `worktree inventory` failed closed with `WORKTREE_DISCOVERY`. The native build now runs `worktree` only on Linux.
