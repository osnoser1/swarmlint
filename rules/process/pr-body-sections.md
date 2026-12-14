---
id: process/pr-body-sections
kind: check
verdict: discourage
applies-to: [any]
blocking: true
---

## Agent failure it prevents

An agent submits a PR with missing verification, performance evidence, or known gaps. Reviewers have to recover that context from CI logs or request it in another round.

## Configuration

Use [the five-section pull request template](../../.github/pull_request_template.md). Run `node tools/check.ts --pr-body <file>` before posting. In CI, pass the proposed body as data on PR events, including edits. Use `n/a: <reason>` when a section does not apply.

## Message contract

Print one finding per missing or empty section. Name the heading, the template, and how to fill in the section.

## Evidence

Agent-orchestration [PR #75](https://github.com/swarm-ax/agent-orchestration/pull/75) made review criteria explicit in a checked template. That change provides an implementation example. The reduction in review rounds from requiring these five sections is unmeasured.

## Cost

Nine alternating full CLI runs on a complete body measured a median of 131 ms before and 123 ms with the section check. The ranges overlap (106–145 ms and 111–162 ms). The check scans one body and shares the existing CLI invocation. Agents fill five fields in their own PRs and share no mutable checklist.

## Exceptions

Use a brief reason when a section does not apply. Apply the check only where a PR body exists.

### Bypass

Deleting or renaming a required heading fails, as does hiding it or its only answer in an HTML comment. Text inside a code fence cannot introduce a section. The template contract test detects changes to its required headings. A reviewer still checks whether the supplied evidence or reason is accurate.
