---
id: typescript/await-thenable
kind: lint
verdict: adopt
applies-to: [typescript]
blocking: true
---

## Agent failure it prevents

An agent awaits a synchronous value after guessing the contract of a helper, obscuring an ordering mistake.

## Configuration

```json oxlint
{
  "rule": "error",
  "options": {
    "typeAware": true
  }
}
```

Set `"typescript/await-thenable": "error"` under `rules` in `.oxlintrc.json`. Enable `options.typeAware` with the project TypeScript configuration.

## Message contract

Name the expression and its type. Remove `await` from a plain value or await the actual promise that represents completion.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/await-thenable).

[t3code's pinned configuration](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/vite.config.ts#L474-L492) disables the rule. [t3code PR #53486](https://github.com/pingdotgg/t3code/pull/53486) documents its error-or-off policy and false-positive triage. It gives no rule-specific rationale or report count for this setting. Measure reports for awaited non-promises in the target codebase before treating this local decision as transferable.

## Cost

Oxlint 1.97.0 reported 0 additional diagnostics with the rule already enabled by correctness at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

### Bypass

Check that the caller still waits for the operation that completes the work. Use a controlled pending promise and verify the caller stays pending until it resolves. Removing an await or casting the value can produce green lint while losing that ordering.
