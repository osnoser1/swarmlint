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

Run `node tools/commit-subject.ts --commit-range <base>..<head>` on the exact PR revisions with full history. Use the default merge-commit block when merge-commit landing, rebase landing, or a linear-history rule requires a PR range without merges. If the repository lands PRs by squash and permits merges in topic branches, pass `--allow-merge-commits`. The range check inspects all introduced commits. Both modes reject subjects that start with `fixup!`, `squash!`, or `amend!`. With the option, that includes merge subjects. Swarmready uses this option in CI.

Configure the optional [squash subject type policy](commit-subject-types.md) independently. For optional local feedback, compose [the hook](../../templates/commit-msg) with the consumer's existing commit-msg hooks or copy it to the path from `git rev-parse --git-path hooks/commit-msg` if there is no existing hook there.

## Message contract

Stay silent on success. Report one line per rejected commit with its ID and a repair command. For a blocked merge, run `git rebase --force-rebase --no-rebase-merges <base>`. For a marker, run `git rebase -i --autosquash <base>` by default and in ranges without merges.

When merges are allowed and the range contains a merge, every marker diagnostic gives the same branch-wide repair. Start with a clean worktree and index on the PR branch. Run `git reset --soft "$(git merge-base <base> HEAD)" && git commit --allow-empty`. Use the target ref for `<base>` and enter a valid squash subject, including any configured commit type. The new commit retains the original HEAD tree and uses the newest common ancestor as its parent when the branch has merged the target. Run the repair once, then rerun the check.

## Evidence

A sibling repo that keeps PR commits audited 650 PRs and recorded 13 evictions and 13 force-pushes before queue reentry in its commit-policy category. The audit grouped base merges with other commit-policy failures, and the policy also enforced commit types. The audit supports blocking base merges when landing keeps PR commits. It did not measure autosquash markers separately. [GitHub squash landing](https://docs.github.com/en/pull-requests/reference/pull-request-merges#squash-and-merge) creates a single commit from the PR changes.

## Cost

On Node 26.15.0, 31 paired runs per scenario found no measurable change. For 30 linear topic commits, the median delta against the default check on main was −0.66 ms with the option (interquartile range −5.56 to +10.01 ms) and −0.52 ms in default mode (−7.78 to +11.67 ms). With a base merge added, the median delta against the previous opt-in implementation was −0.09 ms (−14.48 to +14.06 ms). The timings include Node startup and Git.

An earlier nine-run measurement found a 68 ms median for a valid hook message (62–93 ms). The range check reads PR-only commits in one Git call. CI needs complete Git history on PR events.

## Exceptions

History already reachable from the supplied base is outside the check. Swarmready CI skips this check for push and merge queue events.

## Bypass

With the default merge block, CI detects merges by counting parent IDs, including merges with renamed subjects. In both modes, CI reads committed subjects and catches marker prefixes even if the author skipped the local hook. Use the repair from the diagnostic to retain the changes. A temporary commit with a plain subject is outside the marker check.
