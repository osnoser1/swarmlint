---
id: typescript/no-deprecated
kind: lint
verdict: discourage
applies-to: [typescript]
blocking: false
---

## Agent failure it prevents

An agent follows stale examples and introduces a dependency on an API scheduled for removal.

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

Name the deprecated symbol and the replacement documented in its deprecation note. Migrate to that replacement or isolate unavoidable compatibility code behind an adapter.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/no-deprecated).

Two sibling repos enforce this rule, with path-specific exceptions for migrations in one and legacy code in the other.

In a sibling repo, PR #82 enabled the rule over 36 reports. The suggested replacements did not work with the deployed server version, so the same PR added 26 suppressions; 113 remain. Another sibling repo's PR #476 replaced 45 deprecated type and configuration uses without a behavior change. The [incident search](../../research/lint-incident-evidence.md) found no defect this rule caught or would have caught in three sibling repos.

## Cost

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay showed no stable timing difference: paired medians were +18.0 ms and −3.3 ms across two runs with the engine dependencies installed, with 11 pairs per run. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

That second sibling repo reports 114 across the whole repository, where the rule covers only one application.

## Exceptions

If opting in, use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Exercise the replacement through the original caller with a test that verifies its effect and error behavior.
