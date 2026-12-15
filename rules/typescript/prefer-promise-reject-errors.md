---
id: typescript/prefer-promise-reject-errors
kind: lint
verdict: adopt
applies-to: [typescript]
blocking: true
---

## Agent failure it prevents

An agent rejects with a string and leaves a neighboring caller without a stack or a conventional error object.

## Configuration

```json oxlint
{
  "rule": "error",
  "options": {
    "typeAware": true
  }
}
```

Set `"typescript/prefer-promise-reject-errors": "error"` under `rules` in `.oxlintrc.json`. Enable `options.typeAware` with the project TypeScript configuration.

## Message contract

Name the rejected value. Reject with `new Error(message)` or an existing `Error` instance.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/prefer-promise-reject-errors).

In a sibling repo, PR #9 enabled the rule and found 9 `reject(request.error)` calls in IndexedDB wrappers. `request.error` is typed `DOMException | null`, so a rejection could carry `null` and lose its cause. The fix wrapped each value in an `Error` with `cause`; no failure had been recorded. See the [incident search](../../research/lint-incident-evidence.md).

## Cost

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Enabling it in that sibling repo reported the 9 defects. Another sibling repo that does not enable the rule reports 28.

Isolated runtime for this rule was not measured. The 42-rule overlay showed no stable timing difference: paired medians were +18.0 ms and −3.3 ms across two runs with the engine dependencies installed, with 11 pairs per run. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Assert the caller observes the rejection with the required error or cause. Swallowing it or only logging it must fail the witness.
