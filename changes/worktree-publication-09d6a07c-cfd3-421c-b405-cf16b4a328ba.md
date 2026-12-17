---
package: swarmready-tools
bump: minor
section: Added
---

- Check publication during `swarmready worktree inventory` with `--github-repo OWNER/REPO` and repeatable `--trusted-remote NAME=URL`. Set `--lookup-timeout-ms` and `--forge-max-age-ms` to override the 15 s timeout and 60 s freshness window.
