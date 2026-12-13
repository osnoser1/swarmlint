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

Set `"typescript/no-floating-promises": "error"` under `rules` in `.oxlintrc.json`. Enable `options.typeAware` with the project TypeScript configuration.

## Message contract

Name the promise-producing expression. Await or return it, or attach a rejection handler before intentionally detaching the work.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/no-floating-promises). [t3code's Vite configuration](https://github.com/pingdotgg/t3code/blob/main/vite.config.ts) turns it off for its own idioms. Confirm how the target runtime represents asynchronous work.

## Cost

Oxlint 1.97.0 reported 0 additional diagnostics with the rule already enabled by correctness at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). `--debug timings` recorded 0.313 ms in one combined-rule run on `92b121a`. The base run recorded 0.293 ms for the same rule.

## Exceptions

Use the reported repair. If a verified false positive needs a suppression, name this rule, scope it to the affected line, and give the reason.
