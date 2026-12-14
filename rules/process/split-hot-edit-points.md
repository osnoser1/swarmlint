---
id: process/split-hot-edit-points
kind: check
verdict: adopt
applies-to: [git]
blocking: false
---

## Agent failure it prevents

Agents working on independent items edit the same registry, handwritten list, internal barrel, broad test suite, or shared baseline. Overlapping edits trigger rebases, repeat validation, and merge-queue ejections.

## Configuration

Run `pnpm exec swarmready-hotspots` from a checkout with local history. The check looks for at least four first-parent changes to a path within any 48-hour interval in the latest 100 commits. A merge contributes the paths in its first-parent diff. A squash or direct commit contributes its own paths. The local default-branch ref comes from `origin/HEAD`, with fallbacks to `origin/main`, `origin/master`, `main`, and `master`.

Use `--ref <local-ref>`, `--limit <changes>`, `--interval-hours <hours>`, and `--min-touches <count>` to adjust the sample. Anyone running the same options against the same commit and available history gets the same result. `--blocking` exits 1 for findings, and usage or Git errors exit 2.

## Message contract

Print one line per surviving path with the peak touch count and an admissible repair. Rank likely shared-entry files first, including files named as registries or baselines, indexes with re-export syntax, and JSON arrays or top-level YAML sequences. Rank test suites next. Within a group, sort by count descending, then by path. Print nothing when no path qualifies.

Give each independently edited entry its own file beside its owner. Split hot suites by responsibility and keep one fragment per source file for unavoidable baselines. Import directly from owners within a package and keep its supported public entrypoints.

## Evidence

A sibling repo #788 and a sibling repo #814 report that a shared baseline contributed to six of ten observed conflict removals. Three involved only the baseline. A controlled replay conflicted with the shared JSON and merged cleanly with per-file fragments. The migration required a rebase and repeat validation.

A sibling repo #1115 introduced test-size and internal re-export ratchets. A sibling repo #1119 split three frequently edited test files by responsibility. Same-path overlap went from four of nine concurrent pairs editing those files before the split to zero of one pair editing their replacements after the split, across two 36-hour samples. The small post-split sample limits attribution. A sibling repo #1714 and a sibling repo #1729 record registry conflicts during migrations to ownership-local files.

A November replay in a sibling repo found zero simulated conflicts for a frequently touched main lint config. Use the ranking to find candidates for inspection. Touches alone do not establish shared ownership, concurrent work, or a conflict.

## Cost

On swarmready at `2f3e6da`, the compiled CLI took a median 39.2 ms over 15 warm runs and printed 38 lines (5,156 bytes). Oxlint wall-time medians were 222.4 ms before and 222.0 ms after across nine alternating pairs using `--threads=2 --debug=timings`. The check runs on demand without a shared registry or network requests.

## Exceptions

Inspect a candidate's structure before splitting. Keep documented package endpoints and required generated indexes. Related entries owned and edited together can share a file. Use a full history checkout when a shallow clone cuts off the requested sample.

## Bypass

Compare the repair against the original entries, test declarations, and public exports. Run their existing tests and compare the discovered entries before and after the split. For a reported drop in touches, rerun against the intended branch with the same window and enough local history to cover it.
