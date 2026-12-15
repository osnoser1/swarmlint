---
id: process/worktree-owned-resources
kind: template
verdict: adopt
applies-to: [any]
blocking: false
---

## Agent failure it prevents

A worktree can disappear while its containers, networks, volumes, or other
resources continue to consume shared capacity without an identifiable owner.

## Configuration

Record a stable worktree owner on every created resource, including volumes,
with ownership labels or a durable registry entry. Retain the record until
cleanup completes, including when a checkout or container is already gone.

Retire a PR's worktree when it merges. Where the repository runs its landing
queue as a local service on the same host as the agent worktrees, let the queue
do it: after a PR merges, find the linked worktrees on its head branch and
invoke the repository's [retire command](worktree-retire-command.md), never raw
checkout deletion. Retire only a worktree that is clean, pushed, not in use, and
holds no unexported evidence; otherwise keep it and emit one line with the exact
retire command. Offer a per-PR opt-out label and a global switch. This works
with fire-and-forget landing because the queue, not the agent, observes the
merge.

Back it with a periodic report-only check that lists leftover worktrees, PRs
closed without merging, and registered resources whose owner is gone. The check
deletes nothing; each line names the retire or inspection command. Resolve
uncertain ownership conservatively and leave the resource for inspection.

For a repository without a local queue service, a host-timer reconciler is the
fallback: for a merged or closed PR it invokes the same retire command after the
same eligibility checks, and it removes registered resources whose owner is gone
only after a configurable grace period. Recheck eligibility before destructive
actions and make runs idempotent so concurrent agents and retries do not lose
live resources.

## Message contract

Emit one line per removal identifying the resource; optionally emit a JSON
report. On failure or uncertain ownership, emit one stderr line identifying the
resource and exact configured inspection or retry command. For example, if the
repo provides this command: `reconcile: owner unknown for <resource>. Run repo resources inspect <resource>.`

## Evidence

The [evidence summary](../../research/worktree-lifecycle-agent-evidence.md)
and issue #280 record 14 orphaned database projects after raw harness removal, versus zero
observed in a sibling repo with registered resources. Different environments
prevent causal attribution. A reaper and bridge reclaimed space together; no
false positives were observed in the recorded run. The exact proposed
reconciler and all its eligibility checks have not been evaluated together. A
raw-delete cleanup outside the retire command leaked the resources above; the
merge-time trigger replaces a periodic deleter with the event that ends the
worktree's purpose, but it has not been measured in a consumer yet.

## Cost

The recorded reaper run took about eight minutes, removed 18 items, blocked two
and failed none. Free space rose 275 to 348 GB from the reaper and bridge
combined; this is not a measurement of the reaper alone. This documentation
change adds no lint rule; one lint run took 0.95 s before and 0.88 s after (−0.07 s; single runs, subject to noise).

## Exceptions

Keep dirty, unpushed, open-PR, or ownership-uncertain worktrees and resources.
A preserve request retains both volumes and their ownership records.

## Bypass

Test merged and closed clean worktrees, dirty, unpushed, busy and
evidence-holding worktrees, the opt-out label and global switch, orphaned
resources inside and outside the grace period, preserved volumes, concurrent
runs and missing owner records. Verify retire is invoked for eligible checkouts,
the report-only check deletes nothing,
no live resource is removed, and failures name the next command. Direct removal
of a checkout or unregistered resources fails the probe.
