---
id: process/detect-overlapping-pulls
kind: check
verdict: discourage
applies-to: [git, github]
blocking: false
---

## Agent failure it prevents

Concurrent agents can independently fix the same defect and send both changes through review. Comparing changed paths before opening a pull request surfaces existing work while it is still cheap to inspect.

## Configuration

Run `pnpm overlap` on demand in a GitHub checkout with Node 26, Git, and an authenticated GitHub CLI. The local comparison uses the merge base with `origin/HEAD`. For a different target, pass its local ref, for example `pnpm overlap origin/release`. The comparison includes committed, staged, unstaged, and unignored untracked paths.

## Message contract

Print at most eight matching open pull requests, sorted by shared path count (highest first), then by pull request number. Each line shows the pull number, up to five shared paths with a `+M more` count when truncated, and the exact `gh pr diff` command. Suggest rebasing after the pull lands or coordinating in a comment on it. End with `+J more PRs` if additional matches were omitted. With complete results and no matches, stay silent. Report unavailable or incomplete results on one advisory line and exit zero.

## Evidence

In a sibling repo, PR #528 duplicated PR #524, which had opened an hour earlier. The overlap surfaced after three review rounds and a validation run. PR #540 introduced a detector. This incident is anecdotal evidence. The advisory requires an explicit invocation and live GitHub data, so keep it out of CI and routine local gates. Issue #785 documented quota pressure from per-PR requests. The [GitHub pull request GraphQL schema](https://docs.github.com/en/graphql/reference/pulls) exposes changed paths in the same query as the open pulls.

## Cost

The exact query took 0.59 s against swarmready with six open pull requests. GitHub returned one GraphQL rate-limit point. Running the advisory through pnpm took 0.87 s end to end. Runs with local changes use one request with a 10-second deadline. Checkouts with no local changes use zero requests. There is no shared state or serialized step.

In a local fixture with ten overlapping same-repository pulls, ancestry checks increased median end-to-end runtime from 0.076 s to 0.099 s over five runs. Only overlapping pulls need these local Git checks; no extra GitHub request is made.

## Exceptions

The query scans up to 100 open pulls, most recently updated first, and up to 100 changed paths per pull. It emits an incomplete-results advisory if either connection has another page or unreadable entries. GitHub GraphQL exposes only the destination path for remote renames, so the detector cannot match their source paths. It skips same-repository pulls whose head commit matches local HEAD or whose head branch matches the local branch. It also skips same-repository pulls whose head is an ancestor of local HEAD but not of the chosen base. When the current pull is identifiable, it follows its base branches through same-repository open pulls and skips those parents even if their commits have advanced. A missing or ambiguous link stops the traversal; other pulls remain eligible for reporting. A shared path is a lead to inspect, since independent fixes may touch the same file.

### Bypass

Removing a committed or staged path from the worktree alone does not hide the earlier change. The check includes the paths from each Git layer, including deletions, and reports inaccessible API data explicitly. The process tests detect an implementation that silently skips known overlaps. Running the advisory is optional.
