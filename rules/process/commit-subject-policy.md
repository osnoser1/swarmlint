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

When merges are allowed, an empty range fails the check. Verify the range endpoints and use `git reflog` to find the previous tip if the branch moved. This mode also rejects repair subjects that still contain the subject template.

When the allowed range contains a merge, each marker diagnostic gives the same branch-wide repair with the resolved base SHA. To check locally, run `git fetch` and use the remote-tracking target ref, such as `origin/main`, as the base.

1. On the PR branch with a clean worktree and index, replace `<type>: <subject>` with a valid conventional subject using any configured commit type. Write that one line to the file located by `git rev-parse --git-path SWARMREADY_SQUASH_MSG`.
2. Run the printed command in Bash, POSIX sh, Zsh, or PowerShell 7. It uses `git commit-tree -F` with the original HEAD tree and the merge base as the only parent. It then soft-resets to that commit and runs `git commit --amend --only --allow-empty --no-edit` to run hooks and apply configured signing while excluding previously staged changes.
3. If commit creation fails, HEAD stays at the original tip. If the amend fails or is interrupted, HEAD retains the identical-tree commit and the amend still needs to succeed. Resolve the error and rerun `git commit --amend --only --allow-empty --no-edit`. After the command succeeds, rerun the check before pushing.

With criss-cross merges, `git merge-base` picks one of several merge bases. Using that base as the new commit's parent can introduce a landing conflict. GitHub and the merge queue reject the conflict.

## Evidence

A sibling repo that keeps PR commits audited 650 PRs and recorded 13 evictions and 13 force-pushes before queue reentry in its commit-policy category. The audit grouped base merges with other commit-policy failures, and the policy also enforced commit types. The audit supports blocking base merges when landing keeps PR commits. It did not measure autosquash markers separately. [GitHub squash landing](https://docs.github.com/en/pull-requests/reference/pull-request-merges#squash-and-merge) creates a single commit from the PR changes.

## Cost

On Node 26.15.0, 31 paired runs per scenario found no measurable change against the default check on main. For 30 linear topic commits, the median paired delta was −4.46 ms with the option (interquartile range −27.74 to +10.17 ms) and −13.48 ms in default mode (−43.67 to +19.80 ms). With a base merge added, the opt-in check measured −13.05 ms (−39.51 to +15.48 ms). Timings include Node startup and Git.

An earlier nine-run measurement found a 68 ms median for a valid hook message (62–93 ms). The range check reads PR-only commits with one `git log` call. CI needs complete Git history on PR events.

## Exceptions

History already reachable from the supplied base is outside the check. Swarmready CI skips this check for push and merge queue events.

## Bypass

With the default merge block, CI detects merges by counting parent IDs, including merges with renamed subjects. In both modes, CI reads committed subjects and catches marker prefixes even if the author skipped the local hook. Use the repair from the diagnostic to retain the changes. A temporary commit with a plain subject is outside the marker check.
