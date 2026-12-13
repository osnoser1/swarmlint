---
id: import/no-namespace
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

An agent imports an entire module namespace, making it hard to see which symbols actually form the dependency.

## Configuration

Set `"import/no-namespace": "error"` under `rules` in `.oxlintrc.json`. Include `"import"` in `plugins`.

## Message contract

Name the namespace import. Import the required symbols by name.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/import/no-namespace). [t3code's Node import rule](https://github.com/pingdotgg/t3code/blob/main/oxlint-plugin-t3code/rules/namespace-node-imports.ts) intentionally prefers namespace imports for Node built-ins.

## Cost

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). `--debug timings` recorded 0.019 ms in one combined-rule run on `92b121a`. The base run did not report a timing row for this rule.

## Exceptions

If the repository follows t3code's Node convention, allow proven built-in specifiers via the rule's `ignore` patterns. Recheck that scope with representative imports.
