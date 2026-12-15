---
id: typescript/no-misused-promises
kind: lint
verdict: discourage
applies-to: [typescript]
blocking: false
---

## Agent failure it prevents

An agent supplies an async callback to a synchronous API, leaving the caller unable to observe a rejection.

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

Name the callback and expected type. Keep the callback synchronous and handle rejection explicitly in its body, or use an API whose callback is awaited.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/no-misused-promises).

Two sibling repos enable this rule, with one disabling its void-return callback check. [A practitioner analysis of AI-written code](https://dev.to/pertrai1/i-analyzed-500-ai-coding-mistakes-and-built-an-eslint-plugin-to-catch-them-jme) illustrates a related async callback failure where awaiting inside a mapping callback leaves the resulting array of promises unobserved.

Enabling it in a sibling repo (PR #213) reported 14 async event handlers. The fixes wrapped them in `void` without changing rejection handling. The [incident search](../../research/lint-incident-evidence.md) found no defect this rule caught or would have caught in three sibling repos.

## Cost

Oxlint 1.97.0 reported 0 diagnostics at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay showed no stable timing difference: paired medians were +18.0 ms and −3.3 ms across two runs with the engine dependencies installed, with 11 pairs per run. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

Another sibling repo disables the void-return check. With default options, Oxlint 1.97.0 reported 115 diagnostics there.

## Exceptions

If opting in, use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.

## Bypass

Force the callback promise to reject and assert that the owning operation exposes or handles the failure. Also verify that the callback still performs its work.
