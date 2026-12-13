---
id: typescript/no-unnecessary-type-assertion
kind: lint
verdict: adopt
applies-to: [typescript]
blocking: true
---

## Agent failure it prevents

An agent adds a cast that contributes no validation and signals a guarantee that the program did not check.

## Configuration

```json oxlint
{
  "rule": "error",
  "options": {
    "typeAware": true
  }
}
```

Set `"typescript/no-unnecessary-type-assertion": "error"` under `rules` in `.oxlintrc.json`. Enable `options.typeAware` with the project TypeScript configuration.

## Message contract

Name the redundant assertion and inferred type. Remove the assertion and keep the inferred value.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/no-unnecessary-type-assertion).

[The engine rollout](https://github.com/swarm-ax/agent-orchestration/issues/736) identified a redundant assertion after the tooling changed and routed it for a manual fix. [t3code's configuration](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/vite.config.ts) turns this check off, so remeasure before transferring the engine setting.

## Cost

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). [A later engine probe](https://github.com/swarm-ax/agent-orchestration/issues/736) found 1 after tooling changed. `--debug timings` recorded 0.066 ms in one combined-rule run on `92b121a`. The base run did not report a timing row for this rule.

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.
