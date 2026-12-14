---
id: process/detect-overlapping-pulls
kind: check
verdict: adopt
applies-to: [git, github]
blocking: false
---

## Agent failure it prevents

Concurrent agents can independently fix the same defect and send both changes through review. Comparing changed paths before opening a pull request surfaces existing work while it is still cheap to inspect.

## Configuration

Run `node tools/overlap.ts` in a GitHub checkout with Node 26, Git, and an authenticated GitHub CLI. The local comparison uses the merge base with `origin/HEAD`. For a different target, pass its local ref, for example `node tools/overlap.ts origin/release`. The comparison includes committed, staged, unstaged, and unignored untracked paths.

## Message contract

Print one advisory per matching open pull request with its number, shared paths, and the exact `gh pr diff` command. Sort by shared path count, highest first, then by pull request number. With complete results and no matches, stay silent. Report unavailable or incomplete results on one advisory line and exit zero.

## Evidence

In a sibling repo, PR #528 duplicated PR #524, which had opened an hour earlier. The overlap surfaced after three review rounds and a validation run. PR #540 introduced a detector. Issue #785 documented quota pressure from per-PR requests. The [GitHub pull request GraphQL schema](https://docs.github.com/en/graphql/reference/pulls) exposes changed paths in the same query as the open pulls.

## Cost

The exact query took 0.56 s against swarmready with four open pull requests. GitHub returned one GraphQL rate-limit point. Runs with local changes use one request with a 10-second deadline. Clean branches use zero requests. There is no shared state or serialized step.

## Exceptions

The query scans up to 100 open pulls, most recently updated first, and up to 100 changed paths per pull. It emits an incomplete-results advisory if either connection has another page or unreadable entries. A shared path is a lead to inspect, since independent fixes may touch the same file.

### Bypass

Removing a committed or staged path from the worktree alone does not hide the earlier change. The check includes the paths from each Git layer, including deletions, and reports inaccessible API data explicitly. The process tests detect an implementation that silently skips known overlaps. Running the advisory remains a local workflow step.
