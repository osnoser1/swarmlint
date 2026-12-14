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

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/no-floating-promises).

[t3code's pinned configuration](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/vite.config.ts#L474-L492) disables the rule. [t3code PR #53486](https://github.com/pingdotgg/t3code/pull/53486) documents its error-or-off policy and false-positive triage. It gives no rule-specific rationale or report count for this setting. Measure reports for unobserved promises in the target codebase before treating this local decision as transferable.

## Cost

Oxlint 1.97.0 reported 0 additional diagnostics with the rule already enabled by correctness at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

## Exceptions

Await `node:test` registration promises. Use the normal exception policy for confirmed false positives. The `allowForKnownSafeCalls` option was not tested on the reference snapshot.

### Bypass

Keep a rejection-path fixture and assert it reaches the caller or its explicit error handler. Adding `void` may satisfy the configured rule while the failure still escapes. The fixture must exercise the original operation.
