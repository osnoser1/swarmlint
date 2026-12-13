---
id: import/no-default-export
kind: lint
verdict: discourage
applies-to: [javascript, typescript]
blocking: false
---

## Agent failure it prevents

An agent can import the same default export under many names, making replacements and ownership less visible.

## Configuration

Keep `"import/no-default-export": "off"` by default. If a repository adopts an explicit named-export convention, enable the `import` plugin and set the rule to `"error"`. In the engine, the exact JS plugin override uses `"files": ["tooling/regex-rule.mjs", "tooling/test-timing/rules.mjs"]` and `"rules": {"import/no-default-export": "off"}`. Derive the paths from the repository's `jsPlugins` entries.

## Message contract

Name the declaration and its importing modules. Give the export a name and update consumers to import it by name. For a file that implements a loader contract, use the exact configuration override.

## Evidence

[Oxlint plugin API](https://oxc.rs/docs/guide/usage/linter/js-plugins.md) loads a plugin from its default export. [t3code's Vite config](https://github.com/pingdotgg/t3code/blob/main/vite.config.ts) itself uses the default-export contract for Vite.

## Cost

Oxlint 1.97.0 reported 2 findings in a probe on [the engine snapshot](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json) at `92b121a`. Both came from the two plugin entrypoints. Lint runtime delta: not measured.

## Exceptions

Keep default exports when a tool owns the file's module interface. Scope any override to the actual entry files.
