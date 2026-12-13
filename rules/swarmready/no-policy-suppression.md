---
id: swarmready/no-policy-suppression
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
status: planned
---

## Agent failure it prevents

An agent bypasses a size, boundary, or test-timing rule locally and leaves a project-wide policy unenforced.

## Configuration

Load the planned `@osnoser1/swarmready` JS plugin, set `swarmready/no-policy-suppression` to `error`, and use `respectEslintDisableDirectives: false` for the policy check. Reject named policy disables and any blanket directive covering policy rules.

## Message contract

Name the suppressed policy rule and its admissible repair. Remove the disable and apply the repair. Route any genuine project-wide exception through reviewed policy configuration.

## Evidence

A sibling repo protects boundary and file-size rules this way (PR #1115). The engine lists the port in [its guardrail backlog](https://github.com/osnoser1/agent-orchestration/issues/599).

## Cost

A scan of the reference engine at `92b121a` found 0 existing disables of protected rules. The sibling audit covered 200 PRs and found 37 cross-package relative imports, 279 re-exports, and 43 oversized tests. Lint runtime delta: not measured.

## Exceptions

No inline exceptions. Apply an approved path-specific configuration change only when the policy requires a documented exception.
