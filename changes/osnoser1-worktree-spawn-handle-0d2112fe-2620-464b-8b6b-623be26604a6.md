---
package: swarmready-tools
bump: patch
section: Changed
---

- Worktree inspection checks each program handle before launch so an invalid selection cannot trigger a second Git lookup on PATH.
