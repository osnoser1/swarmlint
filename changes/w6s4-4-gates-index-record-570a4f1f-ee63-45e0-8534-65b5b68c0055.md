---
package: swarmready-tools
bump: minor
section: Changed
---

- Add pure-Node Git index parser, Step 6.4 recovery-record persistence, B4/F4 publication and F3 validation-child gate updates, and F15 removability precheck in shared Gate 64 (tree-walk): worktree inventory now reports unremovable-entry (exit 0) for 0555/non-0700 or foreign-owned directories and parents (including direct children of /tmp) and read-only mounts.
