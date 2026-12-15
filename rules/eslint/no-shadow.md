---
id: eslint/no-shadow
kind: lint
verdict: discourage
applies-to: [javascript, typescript]
blocking: false
---

## Agent failure it prevents

An agent creates a local binding whose name hides a dependency or value used by the surrounding code.

No measured incident shows this failure, so the catalog does not block on it.

## Configuration

The following is the previous opt-in setting. Copy its rule value under `rules` in `.oxlintrc.json` if a local measurement justifies it.

```json oxlint
{
  "rule": "error"
}
```

## Message contract

Name both declarations. Rename the inner binding to describe its distinct role, or use the existing binding.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/no-shadow).

t3code turned the rule off in commit [`dfe0626`](https://github.com/pingdotgg/t3code/commit/dfe06261c459e9171d4fe4807bd1030fa3636b9f) (`fmt`) without a stated reason. Enabling it at the [pinned configuration](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/vite.config.ts#L474-L492) reported 2,111 diagnostics in 888 files. A sample of 15 had 0 bugs, 3 false positives, and 12 style findings. 223 reports are the `it` parameter in `@effect/vitest`'s `it.layer(...)((it) => ...)` pattern.

Enabling it in a sibling repo (PR #75) found 2 shadowed names; both read the intended binding. The [incident search](../../research/lint-incident-evidence.md) found no defect this rule caught or would have caught in three sibling repos.

## Cost

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Oxlint 1.97.0 reported 134 diagnostics in a sibling repo that does not enable the rule, and 32 in another.

## Exceptions

If opting in, use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Retain tests for both values when renaming the inner binding. A reference to the outer binding can silence the lint report and change which dependency the code calls. Exercise the path where the old inner and outer values differ.
