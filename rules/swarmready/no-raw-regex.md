---
id: swarmready/no-raw-regex
kind: lint
verdict: adopt
applies-to: [typescript]
blocking: true
---

## Agent failure it prevents

An agent ports a compatibility-sensitive pattern directly to JavaScript and changes the behavior expected by downstream consumers.

## Configuration

Load `@osnoser1/swarmready` in `jsPlugins` and set `"swarmready/no-raw-regex": "error"` in an override for parity-sensitive modules. See [this repository's Oxlint config](../../.oxlintrc.json) for scoped activation. The rule checks regex literals and reads of the global `RegExp` constructor, including `globalThis.RegExp`, static bracket access and destructuring from `globalThis`. Aliases are reported where they acquire the constructor.

String literals and templates in the first argument to `match`, `matchAll`, and `search` bypass the wrapper. The check also covers literal separators and search strings in `split`, `replace`, and `replaceAll` to surface native matching choices during a parity port. JavaScript treats those string arguments as literal text. The rule matches method names syntactically and does not resolve receiver types or trace pattern variables.

## Message contract

Point to the pattern. Use the compatibility wrapper, for example `pythonRegex` from `src/parity/regex.ts` in the reference engine.

## Evidence

[Engine parity guard](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/tooling/regex-rule.mjs). [Known gaps](https://github.com/osnoser1/agent-orchestration/issues/673).

## Cost

The engine parity scan at `cc772276` reported 6 diagnostics across 10 source files after excluding its wrapper. An unscoped inventory reported 81 diagnostics across 35 engine files and 6,026 across 6,605 t3code application and tooling files at `9742513fc9`. Those counts include ordinary native matching and illustrate the cost of applying the rule outside a parity boundary. Oxlint 1.97.0 recorded 0.448 ms over 377 callbacks in this repository's `oxlint --debug=timings` run.

## Exceptions

Keep ordinary native regex outside parity-sensitive paths. Turn the rule off for the exact compatibility wrapper file with a reviewed Oxlint override. Shadowed constructors and type-only references are allowed.
