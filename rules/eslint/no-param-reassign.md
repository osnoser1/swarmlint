---
id: eslint/no-param-reassign
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

An agent reassigns an argument and makes it hard to reason about the original input while editing the rest of the function.

## Configuration

```json oxlint
{
  "rule": [
    "error",
    {
      "props": false
    }
  ]
}
```

Set `"eslint/no-param-reassign": ["error", {"props": false}]` under `rules` in `.oxlintrc.json`.

## Message contract

Name the reassigned parameter. Assign the derived value to a named local variable or return the transformed result.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/no-param-reassign). [Engine hand-fix inventory](https://github.com/osnoser1/agent-orchestration/issues/736).

## Cost

Oxlint 1.97.0 reported 2 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). `--debug timings` recorded 0.017 ms in one combined-rule run on `92b121a`. The base run did not report a timing row for this rule.

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.
