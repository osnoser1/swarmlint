---
package: swarmready-tools
bump: minor
section: Changed
---

- Add pure-Node Git index parser, Step 6.4 recovery-record persistence and validating reader, B4/F4 publication and F3 validation-child gate updates, and F15 removability precheck in shared Gate 64 (tree-walk) with Linux mount-table agreement in worktree inventory: worktree inventory now reports unremovable-entry (exit 0) for directories or parents missing owner u+rwx (such as 0555/0600), foreign-owned entries or parents (except root-owned sticky parents like /tmp when the worktree and admin are owned by the user with u+rwx; non-root foreign sticky parents advise moving the worktree), and read-only mounts.
