---
id: oxc/no-barrel-file
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

An agent adds a wildcard export to a shared barrel and expands the dependency subtree every importer has to process.

## Configuration

```json oxlint
{
  "rule": [
    "error",
    {
      "threshold": 10
    }
  ]
}
```

Set `"oxc/no-barrel-file": ["error", {"threshold": 10}]` under `rules` in `.oxlintrc.json`.

Enable the `oxc` plugin. Oxlint defaults to 100 reachable modules. The lower threshold of 10 is a probe setting. Measure the target module graph before choosing a threshold.

## Message contract

Name the barrel and the affected import. Replace wildcard re-exports with explicit public exports or import from the relevant leaf.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/oxc/no-barrel-file). A sibling repo's separate internal-barrel audit counted 279 re-exports in 92 application indexes (PR #1115). The audit measured a different, stricter policy.

## Cost

Oxlint 1.97.0 reported 0 diagnostics at threshold 10 in a repeat probe at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). A three-file Oxlint 1.97.0 probe with one leaf, one wildcard barrel, and one importer reported one finding at threshold 0 and zero at threshold 10. Lint runtime delta is unmeasured.

## Exceptions

A public package entrypoint can keep intentional re-exports after checking its graph. For a public entrypoint that needs an exemption, set the rule to `off` in an override scoped to that exact entrypoint. The rule detects oversized wildcard export graphs. Use a separate policy if small internal barrels also need to be prohibited.

### Bypass

Run the scope probe with both a public entrypoint and an internal wildcard barrel. Ensure the internal fixture still reports at the configured threshold. Verify public imports against the package export contract so deleting a supported export cannot satisfy the policy.
