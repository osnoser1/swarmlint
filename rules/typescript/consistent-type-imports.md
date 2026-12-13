---
id: typescript/consistent-type-imports
kind: lint
verdict: discourage
applies-to: [typescript]
blocking: false
---

## Agent failure it prevents

An agent can blur a module's runtime and type dependency edges. On a TypeScript project with verbatim module syntax the compiler already checks imports that must use type modifiers.

## Configuration

Set `"typescript/consistent-type-imports": "off"` under `rules` in `.oxlintrc.json`.

## Message contract

Name the type-only import. Use `import type { Name }` and run the compiler check.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/consistent-type-imports). [The engine compiler configuration](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/tsconfig.json) sets `verbatimModuleSyntax`. [Engine rollout discussion](https://github.com/osnoser1/agent-orchestration/issues/735) records why the extra lint gate was omitted.

## Cost

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). Lint runtime delta: not measured.

## Exceptions

If an adopter wants a particular import declaration style, handle it as a separate convention from the compiler-enforced semantic requirement.
