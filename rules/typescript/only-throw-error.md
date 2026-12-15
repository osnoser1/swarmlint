---
id: typescript/only-throw-error
kind: lint
verdict: strict
promote-when: a flagged throw reproduced losing message or stack on a path that consumes them
tracking-issue: https://github.com/swarm-ax/swarmready/issues/333
applies-to: [typescript]
blocking: false
---

## Agent failure it prevents

An agent throws a string or arbitrary payload, so callers lose stack information and cannot rely on an error contract.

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

Name the thrown expression. Throw an `Error` or, when handling an unknown cause, wrap it with `new Error(message, { cause })`.

## Evidence

The [agent-trace study](https://github.com/swarm-ax/swarmready/issues/328) found 14 sites, 0 defects, and 2 latent risks.

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/only-throw-error). [t3code requires error causes in wrappers](https://github.com/pingdotgg/t3code/blob/main/oxlint-plugin-t3code/rules/require-error-cause.ts).

Enabling it in a sibling repo (PR #213) reported 3 plain-object throws in tests. The same repository needs an `off` override for router `throw redirect()` calls, an idiomatic false positive. The [incident search](../../research/lint-incident-evidence.md) found no defect this rule caught or would have caught in three sibling repos.

## Cost

The macOS trace report recorded 4 tool calls and 2 turns across 2 sites with measurable cost; the independent Linux replication reported no measured cost. The macOS report sums verified calls and turns; shared edits can contribute to more than one site.

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay showed no stable timing difference: paired medians were +18.0 ms and −3.3 ms across two runs with the engine dependencies installed, with 11 pairs per run. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

Oxlint 1.97.0 reported 12 diagnostics in another sibling repo.

## Exceptions

If opting in, use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Assert error identity or cause when callers rely on it. Replacing a required throw with a log or return must fail the rejection test.
