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

Run `node tools/commit-subject.ts --commit-range <base>..<head>` on the exact PR revisions with full history. Use the default merge-commit block when merge-commit landing, rebase landing, or a linear-history rule requires a PR range without merges. If the repository lands PRs by squash and permits merges in topic branches, pass `--allow-merge-commits`. Both modes reject subjects that start with `fixup!`, `squash!`, or `amend!`. Swarmready uses this option in CI.

Configure the optional [squash subject type policy](commit-subject-types.md) independently. For optional local feedback, compose [the hook](../../templates/commit-msg) with the consumer's existing commit-msg hooks or copy it to the path from `git rev-parse --git-path hooks/commit-msg` if there is no existing hook there.

## Message contract

Stay silent on success. Report one line per rejected commit with its ID and a repair command. For a marker on a regular commit, run `git rebase -i --autosquash <base>` in default mode or `git rebase -i --autosquash --rebase-merges --keep-base <base>` when merges are allowed. After autosquash with merges allowed, compare the trees with `git diff ORIG_HEAD HEAD` and restore any changes dropped when Git replayed a merge. For a marker on an allowed merge at HEAD, run `git commit --amend`. For an earlier merge, run `git rebase -i --rebase-merges --keep-base <base>` and change its `merge -C` to `merge -c`. Rebase for a blocked merge.

## Evidence

A sibling repo that keeps PR commits audited 650 PRs and recorded 13 evictions and 13 force-pushes before queue reentry in its commit-policy category. The audit grouped base merges with other commit-policy failures, and the policy also enforced commit types. The audit supports blocking base merges when landing keeps PR commits. It did not measure autosquash markers separately. [GitHub squash landing](https://docs.github.com/en/pull-requests/reference/pull-request-merges#squash-and-merge) creates a single commit from the PR changes.

## Cost

A 31-run paired measurement on Node 24.17.0 found no measurable change. In a linear range of 30 topic commits, the median paired delta with `--allow-merge-commits` was +4.54 ms (interquartile range −5.20 to +15.33 ms). The default-mode control gave +3.96 ms (−10.92 to +18.41 ms). In a range containing a base merge, checking merge subjects for markers added a median +8.35 ms (−3.66 to +14.13 ms) with merges allowed. These measurements include Node startup and Git.

An earlier nine-run measurement found a 68 ms median for a valid hook message (62–93 ms). The range check reads PR-only commits in one Git call. CI needs complete Git history on PR events.

## Exceptions

History already reachable from the supplied base is outside the check. Swarmready CI skips this check for push and merge queue events.

## Bypass

With the default merge block, CI detects merges by counting parent IDs, including merges with renamed subjects. In both modes, CI reads committed subjects and catches marker prefixes even if the author skipped the local hook. Fold temporary commits with autosquash to retain their changes. A temporary commit with a plain subject is outside the marker check.
