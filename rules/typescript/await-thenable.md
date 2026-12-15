---
id: typescript/await-thenable
kind: lint
verdict: discourage
applies-to: [typescript]
blocking: false
---

## Agent failure it prevents

An agent awaits a synchronous value after guessing the contract of a helper, obscuring an ordering mistake.

No measured incident shows this failure, so the catalog does not block on it.

## Configuration

The following is the previous opt-in setting. Copy its rule value under `rules` in `.oxlintrc.json` if a local measurement justifies it. Oxlint's default `correctness` category includes this rule, so type-aware linting runs it unless that category is turned off.

```json oxlint
{
  "rule": "error",
  "options": {
    "typeAware": true
  }
}
```

Enable `options.typeAware` with the project TypeScript configuration.

## Message contract

Name the expression and its type. Remove `await` from a plain value or await the actual promise that represents completion.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/await-thenable).

[t3code PR #2899](https://github.com/pingdotgg/t3code/pull/2899) turned the rule off with 16 other type-aware rules, 17 in total. It gave one reason for the whole block: typed checks stay off until Oxlint's tsgolint path can integrate with `@effect/tsgo` diagnostics. [PR #53461](https://github.com/pingdotgg/t3code/pull/53461) later enabled type-aware linting and left the rule off without comment. Enabling it at the [pinned configuration](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/vite.config.ts#L474-L492) reported 34 diagnostics in 20 files: 0 bugs, 10 false positives over `Promise.all` (9) and `Promise.allSettled` (1) calls that mix promises with plain values, and 24 redundant awaits.

Enabling it in a sibling repo (PR #474) found 2 awaits of plain values in one test. The [incident search](../../research/lint-incident-evidence.md) found no defect this rule caught or would have caught in three sibling repos.

## Cost

Oxlint 1.97.0 reported 0 additional diagnostics with the rule already enabled by correctness at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

## Exceptions

If opting in, use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Check that the caller still waits for the operation that completes the work. Use a controlled pending promise and verify the caller stays pending until it resolves. Removing an await or casting the value can produce green lint while losing that ordering.
