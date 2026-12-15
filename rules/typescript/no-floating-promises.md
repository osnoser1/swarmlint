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

Enabling the rule at [t3code's pinned configuration](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/vite.config.ts#L474-L492) found a latent bug: [`shareGeneratedAttachment`](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/apps/mobile/src/lib/attachmentDownload.ts#L342) starts an asynchronous file write without awaiting it and then shares the file. The function above it awaits the same write. The file can be shared before the write finishes, and a write failure goes unhandled. See the [incident search](../../research/lint-incident-evidence.md).

[t3code PR #2899](https://github.com/pingdotgg/t3code/pull/2899) turned the rule off with 16 other type-aware rules, 17 in total. It gave one reason for the whole block: typed checks stay off until Oxlint's tsgolint path can integrate with `@effect/tsgo` diagnostics. [PR #53461](https://github.com/pingdotgg/t3code/pull/53461) later enabled type-aware linting and left the rule off without comment. The opt-out therefore records no rule-specific counter-evidence.

## Cost

Oxlint 1.97.0 reported 0 additional diagnostics with the rule already enabled by correctness at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

In t3code the rule reported 112 diagnostics in 43 files. A sample of 15 had 1 bug, 6 style findings, and 8 calls whose dropped promise was harmless: top-level `node:test` `test()` calls and `act()` timer wrappers. `test()` calls account for 39 of the 112 reports; the exceptions below resolve them by awaiting registration. Enabling it in a sibling repo (PR #474) reported 30 router navigation calls, all fixed with `void`.

## Exceptions

Await `node:test` registration promises. Use the normal exception policy for confirmed false positives. The `allowForKnownSafeCalls` option was not tested on the reference snapshot.

## Bypass

Keep a rejection-path fixture and assert it reaches the caller or its explicit error handler. Adding `void` may satisfy the configured rule while the failure still escapes. The fixture must exercise the original operation.
