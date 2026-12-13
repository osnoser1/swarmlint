---
id: typescript/no-floating-promises
kind: lint
verdict: adopt
applies-to: [typescript]
blocking: true
---

## Agent failure it prevents

An agent starts asynchronous work and returns before its result or rejection can reach the caller.

## Configuration

```json oxlint
{
  "rule": "error",
  "options": {
    "typeAware": true
  }
}
```

Set `"typescript/no-floating-promises": "error"` under `rules` in `.oxlintrc.json`. Enable `options.typeAware` with the project TypeScript configuration.

Oxlint 1.97.0 flags unawaited Promise-returning `node:test` calls such as `test(...)` and `describe(...)`. Use `await test(...)` and `await describe(...)` in TypeScript tests where test registration returns a promise.

## Message contract

Name the promise-producing expression. Await or return it, or attach a rejection handler before intentionally detaching the work.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/no-floating-promises). [t3code's Vite configuration](https://github.com/pingdotgg/t3code/blob/main/vite.config.ts) turns it off for its own idioms. Confirm how the target runtime represents asynchronous work.

## Cost

Oxlint 1.97.0 reported 0 additional diagnostics with the rule already enabled by correctness at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). `--debug timings` recorded 0.313 ms in one combined-rule run on `92b121a`. The base run recorded 0.293 ms for the same rule.

## Exceptions

Await `node:test` registration promises. Use the normal exception policy for confirmed false positives. The `allowForKnownSafeCalls` option was not tested on the reference snapshot.
