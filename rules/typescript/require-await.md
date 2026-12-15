---
id: typescript/require-await
kind: lint
verdict: discourage
applies-to: [typescript]
blocking: false
---

## Agent failure it prevents

An agent adds `async` to a synchronous function, changing its return contract and the way callers receive errors.

No measured incident shows this failure, so the catalog does not block on it.

## Configuration

The following is the previous opt-in setting. Copy its rule value under `rules` in `.oxlintrc.json` if a local measurement justifies it.

```json oxlint
{
  "rule": "error",
  "options": {
    "typeAware": true
  }
}
```

Enable `options.typeAware` with the project TypeScript configuration.

## Message contract

Name the function. Remove `async` from synchronous work, or await the asynchronous operation that the function owns.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/require-await).

A sibling repo enables the type-aware check at error severity and another enables the syntax-only version in its shared config.

Enabling it in a sibling repo reported 29 functions. The fixes removed `async` or added an `await`. Another sibling repo keeps 1 suppression for an interface that must return a promise. The [incident search](../../research/lint-incident-evidence.md) found no defect this rule caught or would have caught in three sibling repos.

## Cost

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay showed no stable timing difference: paired medians were +18.0 ms and −3.3 ms across two runs with the engine dependencies installed, with 11 pairs per run. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

Oxlint 1.97.0 reported 79 diagnostics in that second sibling repo.

## Exceptions

If opting in, use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Force the operation to fail and verify that callers still receive the intended synchronous error or rejected promise.
