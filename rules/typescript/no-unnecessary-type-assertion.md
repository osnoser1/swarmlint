---
id: typescript/no-unnecessary-type-assertion
kind: lint
verdict: discourage
applies-to: [typescript]
blocking: false
---

## Agent failure it prevents

An agent adds a cast that contributes no validation and signals a guarantee that the program did not check.

No measured incident shows this failure, so the catalog does not block on it.

## Configuration

The following is the previous opt-in setting. Copy its rule value under `rules` in `.oxlintrc.json` if a local measurement justifies it.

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

Name the redundant assertion and inferred type. Remove the assertion and keep the inferred value.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/no-unnecessary-type-assertion).

[The engine rollout](https://github.com/swarm-ax/agent-orchestration/issues/736) identified one redundant assertion and routed it for a manual fix.

[t3code PR #2899](https://github.com/pingdotgg/t3code/pull/2899) turned the rule off with 16 other type-aware rules, 17 in total. It gave one reason for the whole block: typed checks stay off until Oxlint's tsgolint path can integrate with `@effect/tsgo` diagnostics. [PR #53461](https://github.com/pingdotgg/t3code/pull/53461) later enabled type-aware linting and left the rule off without comment. Enabling it at the [pinned configuration](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/vite.config.ts#L474-L492) reported 781 diagnostics in 338 files. All 15 sampled reports were redundant `!` or `as` expressions, with no bug.

The [incident search](../../research/lint-incident-evidence.md) found no defect this rule caught or would have caught in three sibling repos.

## Cost

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). [A later engine probe](https://github.com/swarm-ax/agent-orchestration/issues/736) found 1 after tooling changed.

Oxlint 1.97.0 reported 211 diagnostics in a sibling repo before its PR #213 and 189 in another sibling repo.

## Exceptions

If opting in, use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Use the original type and run type checking plus the boundary behavior tests. Replacing a redundant cast with `any` or a chain of assertions can hide newly weakened input validation.
