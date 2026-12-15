---
id: process/line-limit-headroom
kind: check
verdict: discourage
applies-to: [javascript, typescript]
blocking: false
---

## Agent failure it prevents

Parallel edits push shared modules up against their file-size ceiling. An early advisory gives agents time to extract a coherent responsibility before a later change forces a hurried split or a cosmetic rewrite.

## Configuration

Compare editable JavaScript and TypeScript files against the merge base with the default branch. Include non-ignored untracked files. Skip an unchanged rename only when both paths are sources under the same effective limit and counting options; a rename into a new limit, such as `.txt` to `.ts` or out of a looser override, is checked like an addition. Git pairs renames after clean filters, so a rename is skipped only when the destination's raw bytes (`git hash-object --no-filters`) still match the source blob; files normalized by filters, such as CRLF checkouts, are therefore checked like additions. For each candidate, use the effective `max-lines` ceiling and its `skipComments` and `skipBlankLines` options, including inherited configuration and per-file overrides. Comments and blank lines count by default; comment-only lines and blank lines are omitted when their respective options are enabled. Code with an inline comment still counts. A trailing line terminator adds zero lines.

Every Git call runs with a 10-second process-group deadline; if one does not finish, for example because a clean filter blocks, the check prints one line naming the fix and exits zero. For unstaged rename pairing, hash regular files in one batch with a one-second deadline. If hashing fails or reaches the deadline, check the candidates as additions.

In this repository, [the reference implementation](../../tools/lint-checks/line-headroom.ts) is discovered by `pnpm lint` and surfaced by `pnpm --silent gates`. It reads the root Oxlint configuration and applies matching overrides to each changed path. When no line limit is configured, it stays silent for that path. To choose a different base or explicitly set the same physical limit as the blocking check, run `node tools/lint-checks/line-headroom.ts --base <ref> --max <lines>`. Repeat `--exclude <glob>` to replace the default exclusion (`packages/swarmready/dist/**`) with project-specific generated paths; globs match repository-relative paths. `--max` explicitly uses physical lines and counts comments and blank lines. If the merge base is missing, the check exits zero. Locally it reports how to fetch it or provide a local ref; in a shallow CI clone it stays silent unless `--verbose` is passed. Non-shallow CI checkouts retain the diagnostic. `CI=false` and `CI=0` are treated as local runs.

## Message contract

Emit one line per changed source at or above 90% of the limit. Include the path, observed count, configured limit, and an instruction to move a cohesive responsibility and its related helpers into a sibling module and import it from the original. Keep exit status zero and stay silent below the threshold when the comparison is available.

## Evidence

A closed proposal reported five files near an earlier 800-line ceiling with 24 to 46 commits each over two weeks. One merged at 803 lines and needed a follow-up, and another reached 800 exactly. The proposal documents the observed contention. The benefit of adding a 90% advisory under a 400-line ceiling remains unmeasured. [Incident #717](https://github.com/swarm-ax/agent-orchestration/issues/717).

## Cost

Ten Node 26.15.0 runs per case on a synthetic repository with 1,000 tracked TypeScript files, including startup and Git. Median times were 41.6 ms for an empty diff, 101.2 ms for 1,000 edits below the threshold, and 51.6 ms for 1,000 exact unstaged renames (974.1 ms with one Git process per candidate). All three cases were silent. Each reported file costs one short diagnostic line. The check uses read-only Git operations and creates no shared state.

With changed sources in this repository, seven alternating Node 26.15.0 runs measured median `pnpm lint` at 877.7 ms before direct configuration resolution, 759.8 ms afterward, and 728.6 ms with this check disabled: an added 31.2 ms. Running the check directly fell from 136.1 ms to 44.0 ms. Configurations that cannot be resolved directly fall back to Oxlint's printed configuration. Seven alternating runs on this checkout with changed source files measured a median direct-check time of 81.4 ms before configurable exclusions and counting options and 87.4 ms afterward (+6.0 ms).

## Exceptions

Run the advisory only against editable source with a configured line ceiling. In this repository, the ceiling counts code lines and skips comments and blank lines. By default, this repository excludes its generated package output; custom exclusion globs replace that default.

## Bypass

The advisory follows the configured line count and cannot detect cosmetic compression or deletion of comments or blank lines. This trade-off is acceptable for a non-blocking signal about the remaining configured line budget. Keep the formatter enabled; if a repository opts into a blocking [max-lines rule](../eslint/max-lines.md), review its local threshold and scope. The diagnostic asks for an extraction that preserves behavior at existing call sites.
