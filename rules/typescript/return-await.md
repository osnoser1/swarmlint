---
id: typescript/return-await
kind: lint
verdict: adopt
applies-to: [typescript]
blocking: true
---

## Agent failure it prevents

An agent returns a promise through a local try block and accidentally moves rejection outside the catch or cleanup boundary.

## Configuration

```json oxlint
{
  "rule": ["error", "in-try-catch"],
  "options": {
    "typeAware": true
  }
}
```

Set `"typescript/return-await": ["error", "in-try-catch"]` under `rules` in `.oxlintrc.json`. Enable `options.typeAware` with the project TypeScript configuration.

## Message contract

Identify the affected return. Use `return await operation()` where the local error handler or cleanup owns settlement. Return the promise directly where the caller owns it and the rule requires it.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/return-await).

A sibling repo enables the type-aware rule at error severity. The in-try-catch option protects the local rejection handler.

## Cost

Oxlint 1.97.0 reported 0 diagnostics with the default in-try-catch option at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay added a median 18.0 ms across 11 paired runs with the engine dependencies installed, using `oxlint --threads 1 --type-aware --debug timings -f json -c <config> .`. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Reject the returned promise in a fixture and assert that the original handler runs. Deleting the handler or returning before it can observe rejection must fail.
