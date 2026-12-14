---
id: process/worktree-dependency-sync
kind: template
verdict: discourage
applies-to: [node]
blocking: false
---

## Agent failure it prevents

Agents can run tests against stale dependencies after moving to a commit that
changes a workspace manifest, lockfile, or other install input.

## Configuration

Start with the [worktree setup command](silent-worktree-setup.md) on entry to a
new worktree. If stale dependencies recur, wire the same command into
`post-checkout`, `post-commit`, and `post-merge`. Run it only when the current
worktree lacks a successful install for its current inputs. Include the
lockfile, workspace package manifests (including added and removed ones),
package-manager configuration, patches, and toolchain versions in the inputs.

Keep the successful input fingerprint local to the worktree. Update it only
after installation succeeds and the inputs still match. Invalidate it when
the installed tree is missing. The post-hook should preserve Git's success
status even when the installer fails. Leave the repair diagnostic visible so
the agent knows to synchronize before running validation.

## Message contract

Report one line on failure:
`worktree dependencies are stale. Run pnpm install --frozen-lockfile in this worktree.`

## Evidence

A sibling repo's PR #505 iterated its post-Git install across checkout, merge,
and rebase cases, including keeping Git successful after an installation error.

## Cost

Five warmed, unchanged pnpm 12.29.0 installs of the Swarmready lockfile with
`--frozen-lockfile --offline` took 0.25–0.28 s each (median 0.27 s).
Invoking that command unconditionally adds that cost on every handled event,
before hook startup. The selective hook's overhead has no comparable
measurement. Measure the unchanged path and the changed-input path before
enabling it locally.

## Exceptions

For a worktree with no dependency changes after setup, use the explicit setup
command. A project with measured recurring stale dependencies can evaluate
the selective hook without serializing operations across worktrees.

### Bypass

Exercise a dependency change and verify the resolved package, then force an
install failure. Verify Git succeeds, the diagnostic appears, and the next
attempt retries. Repeat in a second worktree with different inputs. An
unconditional success marker or shared fingerprint fails these probes.
