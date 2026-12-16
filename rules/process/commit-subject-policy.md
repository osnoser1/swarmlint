---
id: process/commit-subject-policy
kind: check
verdict: adopt
applies-to: [any]
blocking: true
---

## Agent failure it prevents

An agent leaves an autosquash marker in the PR range. When landing keeps PR commits, a base merge in the topic branch can also force the author to rewrite and push the branch again.

## Configuration

Run `node tools/commit-subject.ts --commit-range <base>..<head>` on the exact PR revisions with full history. Use the default merge-commit block when merge-commit landing, rebase landing, or a linear-history rule requires a PR range without merges. If the repository lands PRs by squash and permits merges in topic branches, pass `--allow-merge-commits`. This skips merge commits in the range check and still rejects non-merge subjects that start with `fixup!`, `squash!`, or `amend!`. Swarmready uses this option in CI.

Configure the optional [squash subject type policy](commit-subject-types.md) independently. For optional local feedback, compose [the hook](../../templates/commit-msg) with the consumer's existing commit-msg hooks or copy it to the path from `git rev-parse --git-path hooks/commit-msg` if there is no existing hook there.

## Message contract

Stay silent on success. Report one line per rejected commit with its ID and the autosquash command for a marker or the rebase command for a blocked merge.

## Evidence

A sibling repo that keeps PR commits audited 650 PRs and recorded 13 evictions and 13 force-pushes before queue reentry in its commit-policy category. The audit grouped base merges with other commit-policy failures, and the policy also enforced commit types. GitHub squash landing creates a single commit from the PR changes. [GitHub’s squash merge mechanics](https://docs.github.com/en/pull-requests/reference/pull-request-merges#squash-and-merge)

## Cost

Over 31 paired warm CLI runs on Node 26.15.0 with 30 topic commits, switching from the original check to the updated check with `--allow-merge-commits` took 77.29 ms to 74.98 ms on a linear range (−2.26 ms median paired delta). With a base merge added, the original rejected the range in 86.73 ms and the updated check accepted it in 81.42 ms (−6.14 ms median paired delta). Both measurements include Node startup and Git.

An earlier nine-run measurement found a 68 ms median for a valid hook message (62–93 ms). The range check reads PR-only commits in one Git call. CI needs complete Git history on PR events.

## Exceptions

History already reachable from the supplied base is outside the check. Swarmready CI skips this check for push and merge queue events.

## Bypass

With the default merge block, CI detects merges by counting parent IDs, including merges with renamed subjects. In both modes, CI reads committed subjects and catches marker prefixes even if the author skipped the local hook. Fold temporary commits with autosquash to retain their changes. A temporary commit with a plain subject is outside the marker check.
