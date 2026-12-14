---
id: import/no-namespace
kind: lint
verdict: discourage
applies-to: [javascript, typescript]
blocking: false
---

## Agent failure it prevents

An agent imports an entire module namespace, making it hard to see which symbols actually form the dependency.

## Configuration

Keep `"import/no-namespace": "off"` under `rules` in `.oxlintrc.json`. Include `"import"` in `plugins`.

## Message contract

For a clarity fix, name the namespace import and use named imports for the required symbols. Keep the namespace form where the project deliberately uses that convention for Node built-ins.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/import/no-namespace). [t3code's Node import rule](https://github.com/pingdotgg/t3code/blob/main/oxlint-plugin-t3code/rules/namespace-node-imports.ts) intentionally prefers namespace imports for Node built-ins.

## Cost

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay added a median 18.0 ms across 11 paired runs with the engine dependencies installed, using `oxlint --threads 1 --type-aware --debug timings -f json -c <config> .`. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

If a local policy uses the rule, preserve a deliberate Node namespace convention with the rule's `ignore` patterns for the relevant built-in specifiers.

## Bypass

Exercise the named imports through existing consumers. Include any public namespace shape used by callers in the API contract.
