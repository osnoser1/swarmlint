---
id: process/doc-reference-integrity
kind: check
verdict: discourage
applies-to: [markdown, node]
blocking: true
---

## Agent failure it prevents

An agent can follow a local documentation link or copy a command after a parallel change has moved its target or renamed its script. Checking the documents against the current checkout catches these stale references without asking contributors to update a shared registry.

## Configuration

Run `node tools/lint-checks/docs-links.ts` from a checkout with Node 26. The lint runner discovers the script by filename. It validates relative and repository-root paths, images, reference definitions, Markdown fragments, literal pnpm script invocations, and literal `node tools/…` paths. It resolves scripts from the nearest package manifest above the document or the workspace selected by an exact package name or `./workspace` filter. Quoting a literal filter does not change how it resolves.

The check scans all tracked and non-ignored untracked Markdown files in the checkout. It checks incoming links from unchanged documents when targets move or anchors change.

## Message contract

Print one line per failed reference with its file, line, and repair. Name an existing anchor, the manifest and its scripts, or the type of path to substitute. Exit with status 1 when any reference fails. Success is silent.

## Evidence

A sibling repo replaced links to personal worktrees with relative paths and added link validation in PR #345. Another sibling repo introduced documentation gates in PRs #352 and #474. Neither audit quantified how often stale references caused failures. The initial Swarmready scan found zero violations, so the check has limited evidence for general adoption.

## Cost

On Node 26.15.0, seven interleaved runs over 107 Markdown files had a median wall time of 66 ms for the standalone full check. Median lint wall time rose from 384 ms to 455 ms with the check enabled, a 71 ms increase. No additional runtime dependencies, network calls, or writes are required by the check.

## Exceptions

The check uses a small parser for the Markdown forms in this repository. External URLs, links in fenced samples, dynamic workspace selectors, and shell command expansions are outside its scope. It checks missing reference labels only when the document contains a reference definition and the bracketed text resembles a link. It skips fragment validation when an unrecognized HTML entity makes the target’s anchors uncertain. It reads commands as text. The existing privacy check handles personal paths.
