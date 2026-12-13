---
id: unicorn/no-process-exit
kind: lint
verdict: adopt
applies-to: [javascript, typescript, node]
blocking: true
---

## Agent failure it prevents

An agent exits from shared code before the caller can report an error or flush pending output.

## Configuration

```json oxlint
{
  "rule": "error"
}
```

Set `"unicorn/no-process-exit": "error"` under `rules` in `.oxlintrc.json`.

Use an override with `"unicorn/no-process-exit": "off"` only for explicit CLI entrypoints that must terminate immediately.

## Message contract

Name the exit call. Return an exit status to the entrypoint, throw a typed error, or set `process.exitCode` and let cleanup finish.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/unicorn/no-process-exit). [Engine hand-fix inventory](https://github.com/osnoser1/agent-orchestration/issues/736).

## Cost

Oxlint 1.97.0 reported 2 diagnostics before CLI overrides, both in tooling entrypoints at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/osnoser1/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). `--debug timings` recorded 0.034 ms in one combined-rule run on `92b121a`. The base run did not report a timing row for this rule.

## Exceptions

An entrypoint needing immediate termination must document why normal shutdown is insufficient.
