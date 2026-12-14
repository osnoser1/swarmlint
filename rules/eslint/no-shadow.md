---
id: eslint/no-shadow
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

An agent creates a local binding whose name hides a dependency or value used by the surrounding code.

## Configuration

```json oxlint
{
  "rule": "error"
}
```

Set `"eslint/no-shadow": "error"` under `rules` in `.oxlintrc.json`.

## Message contract

Name both declarations. Rename the inner binding to describe its distinct role, or use the existing binding.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/no-shadow).

[t3code's pinned configuration](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/vite.config.ts#L474-L492) disables the rule. [t3code PR #53486](https://github.com/pingdotgg/t3code/pull/53486) documents its error-or-off policy and false-positive triage. It gives no rule-specific rationale or report count for this setting. Measure reports for shadowing in the target codebase before treating this local decision as transferable.

## Cost

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

### Bypass

Retain tests for both values when renaming the inner binding. A reference to the outer binding can silence the lint report and change which dependency the code calls. Exercise the path where the old inner and outer values differ.
