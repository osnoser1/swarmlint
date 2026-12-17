---
package: swarmready-tools
bump: patch
section: Added
---

- Worktree inventory checks orchestration ownership and other processes before clearing a checkout for further inspection. Pass `--ownership none` for standalone repositories or `--ownership CONFIG` for a trusted snapshot file or command. Text output includes the ownership mode between the reason and the next command.
