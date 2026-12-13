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

Run `node tools/lint-checks/docs-links.ts` from a checkout with Node 26. The lint runner discovers the script by filename. It validates relative and repository-root paths, images, reference definitions, Markdown fragments, literal pnpm script invocations, and literal `node tools/…` paths. It resolves scripts from the root manifest or the workspace selected by an exact package name or `./workspace` filter.

Set `SWARMREADY_DOCS_BASE` to a comparison commit to scan changed Markdown and the README and AGENTS entry points. The scan expands to the full checkout when a path disappears or a package manifest changes. Run the full scan to check incoming links from unchanged documents.

## Message contract

Print one line per failed reference with its file, line, and repair. Name an existing anchor, the manifest and its scripts, or the type of path to substitute. Exit with status 1 when any reference fails. Success is silent.

## Evidence

A sibling repo replaced links to personal worktrees with relative paths and added link validation in PR #345. Another sibling repo introduced documentation gates in PRs #352 and #474. Neither audit quantified how often stale references caused failures. The initial Swarmready scan found zero violations, so the check has limited evidence for general adoption.

## Cost

On Node 26.15.0, five runs over 106 Markdown files had a median wall time of 50 ms for the standalone full check and 50 ms with a comparison base. Median lint wall time over five interleaved runs went from 330 ms to 370 ms. No additional runtime dependencies, network calls, or writes are required by the check.

## Exceptions

The check uses a small parser for the Markdown forms in this repository. External URLs, links in fenced samples, dynamic workspace selectors, and shell command expansions are outside its scope. It reads commands as text. The existing privacy check handles personal paths.
