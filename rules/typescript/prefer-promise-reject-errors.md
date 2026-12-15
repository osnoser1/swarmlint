---
id: typescript/prefer-promise-reject-errors
kind: lint
verdict: strict
promote-when: a flagged reject reproduced losing message or stack on a path that consumes them
tracking-issue: https://github.com/swarm-ax/swarmready/issues/334
applies-to: [typescript]
blocking: false
---

## Agent failure it prevents

An agent rejects with a string and leaves a neighboring caller without a stack or a conventional error object.

This rule is enabled according to its catalog verdict.

## Configuration

The generated preset for this verdict uses this setting.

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

Name the rejected value. Reject with `new Error(message)` or an existing `Error` instance.

## Evidence

The [agent-trace study](https://github.com/swarm-ax/swarmready/issues/328) found 8 sites, 0 defects, and 2 latent risks.

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/prefer-promise-reject-errors).

Enabling it in a sibling repo (PR #9) reported 9 `reject(request.error)` calls in IndexedDB wrappers, each inside the request's own `error` listener. `request.error` is typed `DOMException | null`, but the [IndexedDB specification](https://w3c.github.io/IndexedDB/#asynchronously-execute-a-request) sets it before it fires that event, and a `DOMException` is already an `Error`. The reports were type-level, not defects; the fix wrapped each value in an `Error` with `cause`. The [incident search](../../research/lint-incident-evidence.md) found no defect this rule caught or would have caught in three sibling repos.

## Cost

The macOS trace report recorded 3 tool calls and 3 turns across 3 sites with measurable cost; the independent Linux replication reported no measured cost. The macOS report sums verified calls and turns; shared edits can contribute to more than one site.

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay showed no stable timing difference: paired medians were +18.0 ms and −3.3 ms across two runs with the engine dependencies installed, with 11 pairs per run. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

Oxlint 1.97.0 reported 28 diagnostics in another sibling repo.

## Exceptions

If opting in, use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Assert the caller observes the rejection with the required error or cause. Swallowing it or only logging it must fail the witness.
