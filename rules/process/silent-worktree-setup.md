---
id: process/silent-worktree-setup
kind: template
verdict: adopt
applies-to: [node]
blocking: false
---

## Agent failure it prevents

A new worktree needs its own installed dependency tree. Reusing another
worktree's installation can pick up dependencies from the other branch.
Default install logs also repeat on every successful setup.

## Configuration

Run the following from the new worktree root with the repository-pinned Node
and pnpm. It can be the body of the repository's worktree setup script:

```sh
if pnpm install --frozen-lockfile --offline >/dev/null 2>&1 ||
   pnpm install --frozen-lockfile --prefer-offline >/dev/null 2>&1; then
  exit 0
fi
printf '%s\n' 'worktree dependencies are stale. Run pnpm install --frozen-lockfile in this worktree.' >&2
exit 1
```

For teardown, see [worktree retirement](worktree-retire-command.md).

Keep the dependency tree in that worktree. Let pnpm manage the shared package
store. Both attempts use the committed lockfile.

## Message contract

Success emits nothing. Failure emits the same line as the
[dependency sync hook](worktree-dependency-sync.md) on stderr and exits nonzero:
`worktree dependencies are stale. Run pnpm install --frozen-lockfile in this worktree.`

## Evidence

Agent-orchestration PRs #656 and #663 documented a cold-home offline failure
when pnpm needed a package-manager download. An offline-first setup with a
cache-preferred fallback covered both store states.

## Cost

On the Swarmready lockfile with Node 26.15.0 and pnpm 12.29.0, three fresh
worktrees with a populated shared store took 0.73–1.36 s for the first offline
install (median 0.92 s); repeats took 0.63–0.92 s (median 0.71 s). The host
was heavily loaded (one-minute load average about 111), so timings vary with
contention. A store miss can run both attempts and adds registry latency. No
manual locking across agents is needed.

## Exceptions

An air-gapped environment can use only the first attempt and keep the
failure status and a repair command that points to its local store setup.

## Bypass

Run setup in a fresh worktree and exercise a command that imports an installed
dependency. Force both install attempts to fail and check the exit status and
the repair line. Skipping installation or swallowing the failure fails these
probes.
