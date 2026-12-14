---
id: typescript/only-throw-error
kind: lint
verdict: adopt
applies-to: [typescript]
blocking: true
---

## Agent failure it prevents

An agent throws a string or arbitrary payload, so callers lose stack information and cannot rely on an error contract.

## Configuration

```json oxlint
{
  "rule": "error",
  "options": {
    "typeAware": true
  }
}
```

Set `"typescript/only-throw-error": "error"` under `rules` in `.oxlintrc.json`. Enable `options.typeAware` with the project TypeScript configuration.

## Message contract

Name the thrown expression. Throw an `Error` or, when handling an unknown cause, wrap it with `new Error(message, { cause })`.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/only-throw-error). [t3code requires error causes in wrappers](https://github.com/pingdotgg/t3code/blob/main/oxlint-plugin-t3code/rules/require-error-cause.ts).

## Cost

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Assert error identity or cause when callers rely on it. Replacing a required throw with a log or return must fail the rejection test.
