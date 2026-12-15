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

Run `node tools/lint-checks/docs-links.ts` from a checkout with Node 26. The lint runner discovers the script by filename. It validates relative and repository-root paths, images, reference definitions, Markdown fragments and GitHub source line anchors, literal pnpm script invocations, and literal `node tools/…` paths. It resolves scripts from the nearest package manifest above the document (including package READMEs for consumers) or the workspace selected by a literal package name or `./workspace` filter. Quoting a literal filter does not change how it resolves. Implicit pnpm commands also accept locally installed binaries.

The check scans all tracked and non-ignored untracked Markdown files in the checkout. It checks incoming links from unchanged documents when targets move or anchors change.

## Message contract

Print one line per failed reference with its file, line, and repair. Name an existing anchor, the manifest and its scripts, or the type of path to substitute. Exit with status 1 when any reference fails. Success is silent.

## Evidence

A sibling repo replaced links to personal worktrees with relative paths and added link validation in PR #345. Another sibling repo introduced documentation gates in PRs #352 and #474. [The documentation and skills research](../../research/docs-skills-agent-evidence.md) found several skill-heavy repositories use link and anchor checks alongside progressive disclosure, but did not measure failures prevented. Neither audit quantified how often stale references caused failures. The initial Swarmready scan found zero violations, so the check has limited evidence for general adoption.

## Cost

On Node 26.15.0, seven interleaved runs over 107 Markdown files had a median wall time of 66 ms for the standalone full check. Median lint wall time rose from 384 ms to 455 ms with the check enabled, a 71 ms increase. No additional runtime dependencies, network calls, or writes are required by the check.

## Exceptions

The check uses a small parser for the Markdown forms in this repository. External URLs, links in fenced samples, dynamic or ambiguous workspace selectors, and shell command expansions are outside its scope. Commands following another command on the same line or code span, pnpm options before the command other than the supported silent and filter options, and raw HTML link and image targets are not checked. Uppercase and angle-bracket script placeholders are skipped. It checks missing reference labels only when the document contains a reference definition and the bracketed text resembles a link. It skips fragment validation when an unrecognized HTML entity makes the target’s anchors uncertain. It reads commands as text. The existing privacy check handles personal paths.

## Bypass

Removing a documentation reference also removes its validation; this check cannot determine whether the documentation still describes the intended workflow. Review and behavioral tests must detect missing documentation or weakened behavior.
