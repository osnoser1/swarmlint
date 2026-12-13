---
id: swarmready/no-raw-regex
kind: lint
verdict: adopt
applies-to: [typescript]
blocking: true
status: planned
---

## Agent failure it prevents

An agent ports a compatibility-sensitive pattern directly to JavaScript and changes the behavior expected by downstream consumers.

## Configuration

Load the planned `@osnoser1/swarmready` JS plugin and set `swarmready/no-raw-regex` to `error`. Enable only in modules that must preserve the matching semantics of another runtime. Catch raw literals and constructors, including aliases and string patterns on string methods where the API interprets the argument as a pattern.

## Message contract

Point to the pattern. Use the compatibility wrapper, for example `pythonRegex` from `src/parity/regex.ts` in the reference engine.

## Evidence

[Engine parity guard](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/tooling/regex-rule.mjs). [Known gaps](https://github.com/osnoser1/agent-orchestration/issues/673).

## Cost

The reference configuration reported 0 current lint findings. Follow-up review identified 3 uncovered pattern forms, so the zero count covers the existing implementation only. Lint runtime delta: not measured.

## Exceptions

Scope the rule off in the wrapper that owns raw pattern construction. Keep ordinary native regex outside parity-sensitive paths.
