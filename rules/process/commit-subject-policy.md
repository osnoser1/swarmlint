---
id: process/commit-subject-policy
kind: check
verdict: adopt
applies-to: [any]
blocking: true
---

## Agent failure it prevents

An agent leaves an autosquash marker or merges the base branch into its topic branch. A linear-history landing workflow then requires the author to rewrite and push the branch again.

## Configuration

Run `node tools/commit-subject.ts --commit-range <base>..<head>` on the exact PR revisions with full history. The default blocks only merge commits and subjects that start with `fixup!`, `squash!`, or `amend!`. The optional [squash subject type policy](commit-subject-types.md) is configured independently. For optional local feedback, compose [the hook](../../templates/commit-msg) with the consumer's existing commit-msg hooks or copy it to the path from `git rev-parse --git-path hooks/commit-msg` if there is no existing hook there.

## Message contract

Name the rejected commit and provide the autosquash or rebase command that preserves the branch's changes.

## Evidence

A sibling repo's audit of 650 PRs recorded the category "commit policy incl. base merge: 13 evictions, 13 force-pushes" before queue reentry. The policy also enforced commit types, and the audit did not break the counts down by cause. This evidence supports checking for base merges before queue admission; it does not separately measure temporary-marker checks. See [GitHub’s squash merge mechanics](https://docs.github.com/en/pull-requests/reference/pull-request-merges#squash-and-merge).

## Cost

Nine local Node CLI runs measured a median of 60 ms for an empty range and 68 ms for a valid hook message (51–78 ms and 62–93 ms). The range path reads only PR-only commits in one Git call. The optional hook runs independently for each author. CI needs complete Git history on PR events.

## Exceptions

History already reachable from the supplied base is outside the check. Swarmready CI skips this check for push and merge queue events.

### Bypass

Renaming a merge commit cannot hide its multiple parents. CI checks actual commit objects, including commits created without hooks. Autosquash can fold temporary commits while retaining their changes. The check does not attempt to infer intent from an otherwise valid subject.
