---
id: eslint/max-depth
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

An agent adds nested cases to an already complex function, making it difficult to tell which conditions guard a mutation.

## Configuration

```json oxlint
{
  "rule": [
    "error",
    {
      "max": 4
    }
  ]
}
```

Set `"eslint/max-depth": ["error", {"max": 4}]` under `rules` in `.oxlintrc.json`.

## Message contract

Name the location, depth and limit. Use guard clauses or extract a named operation until blocks are at most four levels deep.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/max-depth). [Engine hand-fix inventory](https://github.com/osnoser1/agent-orchestration/issues/736).

## Cost

Oxlint 1.97.0 reported 8 diagnostics at depth 4, including 7 in the shell scanner at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). `--debug timings` recorded 0.027 ms in one combined-rule run on `92b121a`. The base run did not report a timing row for this rule.

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.
