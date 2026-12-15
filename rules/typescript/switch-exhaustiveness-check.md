---
id: typescript/switch-exhaustiveness-check
kind: lint
verdict: strict
promote-when: a flagged switch without a never guard whose unhandled case yields a reproducible wrong result
tracking-issue: https://github.com/swarm-ax/swarmready/issues/335
applies-to: [typescript]
blocking: false
---

## Agent failure it prevents

An agent adds a union member and leaves a switch in a different module without behavior for it.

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

Retain the default `requireDefaultForNonUnion: false`. Measure the stricter option separately before changing it.

## Message contract

Name the uncovered members. Add a case for each and keep the discriminated union so future additions remain visible.

## Evidence

The [agent-trace study](https://github.com/swarm-ax/swarmready/issues/328) found 66 sites, 1 defect, and 3 latent risks.

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/switch-exhaustiveness-check).

Two sibling repos enable this rule. [The engine policy discussion](https://github.com/swarm-ax/agent-orchestration/issues/729) adopted modified complexity specifically so exhaustive switches stay practical.

Enabling it in a sibling repo (PR #213) replaced 1 `default` branch with explicit cases without a behavior change. 3 suppressions over syntax-node unions remain there. The [incident search](../../research/lint-incident-evidence.md) found no defect this rule caught or would have caught in three sibling repos.

## Cost

The macOS trace report recorded 6 tool calls and 1 turn for 1 site with measurable cost. The independent Linux replication reported a median of 6.5 turns for 2 sites and 4 calls for 3 sites. The macOS report sums verified calls and turns; shared edits can contribute to more than one site.

Oxlint 1.97.0 reported 0 diagnostics with default options at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay showed no stable timing difference: paired medians were +18.0 ms and −3.3 ms across two runs with the engine dependencies installed, with 11 pairs per run. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

Oxlint 1.97.0 reported 21 diagnostics in another sibling repo, which treats `default` as exhaustive.

## Exceptions

If opting in, use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Add a union variant in a negative compile probe and require a diagnostic. A default branch that silently absorbs the new case must fail an exhaustiveness or behavior test.
