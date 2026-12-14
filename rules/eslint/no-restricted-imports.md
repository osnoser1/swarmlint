---
id: eslint/no-restricted-imports
kind: lint
verdict: adopt
applies-to: [javascript, typescript, project-specific]
blocking: true
---

## Agent failure it prevents

An agent reaches around a runtime boundary to call a lower-level dependency from an unrelated part of the tree.

## Configuration

Configure this rule locally. Its settings depend on the repository.

Set `"eslint/no-restricted-imports": ["error", {"paths": [{"name": "node:child_process", "message": "Use the process adapter from tooling instead of importing node:child_process here."}]}]` under `rules` in `.oxlintrc.json`.

For the example, turn this restriction off in `tooling/**/*` and `**/*.process.test.ts`. If other restrictions apply, repeat those in the override. Tailor the message to the actual owner path and include other spellings such as `child_process` if the project permits them.

## Message contract

Name the prohibited import and the exact approved wrapper or subpath. Include that replacement in each restriction's `message`.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/no-restricted-imports). [t3code's restricted imports](https://github.com/pingdotgg/t3code/blob/main/vite.config.ts) name the preferred package subpath or component.

## Cost

Oxlint 1.97.0 reported 8 matches for the node:child_process example before overrides at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). The report observed all eight matches in intended process-owning code. The override was recommended from that inventory.

Isolated runtime for this rule was not measured. The 42-rule overlay added a median 18.0 ms across 11 paired runs with the engine dependencies installed, using `oxlint --threads 1 --type-aware --debug timings -f json -c <config> .`. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

## Exceptions

Restrict the exception to paths that own process control or test it directly.

## Bypass

Apply the import boundary to helper modules as well as callers. Add an indirect-use fixture when moving a restricted dependency into a helper could hide it.
