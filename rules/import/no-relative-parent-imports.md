---
id: import/no-relative-parent-imports
kind: lint
verdict: discourage
applies-to: [javascript, typescript]
blocking: false
---

## Agent failure it prevents

An agent can import a private leaf across a package boundary, while local parent-relative test imports are ordinary dependencies.

## Configuration

Set `"import/no-relative-parent-imports": "off"` under `rules` in `.oxlintrc.json`.

## Message contract

Use a public package entrypoint across package boundaries. Keep direct relative imports inside the package where they identify the real owner.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/import/no-relative-parent-imports). [Public subpath restrictions in t3code](https://github.com/pingdotgg/t3code/blob/main/vite.config.ts) target particular cross-package imports.

## Cost

Oxlint 1.97.0 reported 3 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). Lint runtime delta: not measured.

## Exceptions

Leave the generic gate disabled. Apply repository-specific constraints where the behavior or dependency needs protection.
