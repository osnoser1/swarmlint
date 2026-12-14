---
id: import/max-dependencies
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

An agent keeps adding imports to a module that already coordinates unrelated collaborators.

## Configuration

```json oxlint
{
  "rule": [
    "error",
    {
      "max": 10,
      "ignoreTypeImports": false
    }
  ]
}
```

Set `"import/max-dependencies": ["error", {"max": 10, "ignoreTypeImports": false}]` under `rules` in `.oxlintrc.json`. Include `"import"` in `plugins`.

## Message contract

Name the file, count and limit. Extract a distinct responsibility into a focused module while keeping its real dependencies direct.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/import/max-dependencies).

A sibling repo's renderer restricts modules to 14 runtime imports while excluding type-only imports. Its shared configuration uses the same threshold as an advisory setting.

## Cost

Oxlint 1.97.0 reported 0 diagnostics at the default limit of 10 imports at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay added a median 18.0 ms across 11 paired runs with the engine dependencies installed, using `oxlint --threads 1 --type-aware --debug timings -f json -c <config> .`. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

A composition root may need a narrow override at a measured limit. Preserve direct imports and avoid creating a barrel for the count.

## Bypass

Use direct dependency checks or graph inspection to find wrapper barrels created solely to reduce the import count.
