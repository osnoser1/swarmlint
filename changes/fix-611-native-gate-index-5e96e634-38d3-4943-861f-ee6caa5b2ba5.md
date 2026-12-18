---
package: swarmready-tools
bump: patch
section: Fixed
---

- Run `swarmready worktree` commands from the native binary without its build checkout. The native binaries of `tools-v0.1.0` through `tools-v0.4.0` fail every `worktree` command with `COMMAND_FAILED` (ENOENT on the build checkout's `src/worktree/gates`).
