---
id: typescript/no-unnecessary-condition
kind: lint
verdict: adopt
applies-to: [typescript]
blocking: true
---

## Agent failure it prevents

An agent adds branches for impossible states, obscuring the real contract and leaving future edits to maintain dead paths.

## Configuration

```json oxlint
{
  "rule": "error",
  "options": {
    "typeAware": true
  }
}
```

Set `"typescript/no-unnecessary-condition": "error"` under `rules` in `.oxlintrc.json`. Enable `options.typeAware` with the project TypeScript configuration.

Oxlint lists this rule in nursery. Recheck the rule on Oxlint upgrades.

## Message contract

Name the condition and the type that makes it constant. Remove the branch, or correct the boundary type and validate the input if the state can occur.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/no-unnecessary-condition).

A sibling repo enables this rule at error severity. [The engine rollout](https://github.com/swarm-ax/agent-orchestration/issues/736) identified three guards after the test-timing tooling changed and routed them for manual fixes.

## Cost

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). [A later engine probe](https://github.com/swarm-ax/agent-orchestration/issues/736) found 3 in rewritten test tooling.

Isolated runtime for this rule was not measured. The 42-rule overlay showed no stable timing difference: paired medians were +18.0 ms and −3.3 ms across two runs with the engine dependencies installed, with 11 pairs per run. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

A local variable that only a callback reassigns is a known false positive: TypeScript keeps the narrowed literal type across the `await`, because [control flow does not track assignments inside callbacks](https://github.com/microsoft/TypeScript/issues/9998), so `if (cancelled)` reports as always falsy. Do not remove the check. Track cancellation with an `AbortController` and read `controller.signal.aborted`, which Oxlint 1.97.0 does not report ([#233](https://github.com/swarm-ax/swarmready/issues/233)).

## Bypass

Test the public contract across valid runtime inputs before removing a branch. If the branch can occur, fix the input type and retain the handling.
