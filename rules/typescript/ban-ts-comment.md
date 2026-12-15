---
id: typescript/ban-ts-comment
kind: lint
verdict: discourage
applies-to: [typescript]
blocking: false
---

## Agent failure it prevents

An agent hides a compiler error with a directive whose justification cannot be evaluated by the next editor.

No measured incident shows this failure, so the catalog does not block on it.

## Configuration

The following is the previous opt-in setting. Copy its rule value under `rules` in `.oxlintrc.json` if a local measurement justifies it.

```json oxlint
{
  "rule": [
    "error",
    {
      "ts-ignore": true,
      "ts-nocheck": true,
      "ts-expect-error": "allow-with-description",
      "minimumDescriptionLength": 10
    }
  ]
}
```

## Message contract

Name the directive. Fix the type error or, for an intentional negative type test, use `@ts-expect-error -- <reason>` with at least 10 characters of description.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/typescript/ban-ts-comment). [t3code's suppression reason rule](https://github.com/pingdotgg/t3code/blob/main/oxlint-plugin-t3code/rules/require-suppression-reason.ts) provides a cross-directive reference.

Enabling it reported 3 directives in each of two sibling repos. No fix exposed a hidden bug. The [incident search](../../research/lint-incident-evidence.md) found no defect this rule caught or would have caught in three sibling repos.

## Cost

Oxlint 1.97.0 reported 0 diagnostics with default options at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json). The stricter description minimum was recommended after the default-options probe.

Isolated runtime for this rule was not measured. The 42-rule overlay showed no stable timing difference: paired medians were +18.0 ms and −3.3 ms across two runs with the engine dependencies installed, with 11 pairs per run. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

Both sibling repos report 0 at their current heads.

## Exceptions

Keep an intentional expected error on the smallest applicable line and describe the type contract being tested.

## Bypass

Run the compiler on the repaired code and preserve a negative type fixture for the original error. An unsafe cast or a softer compiler setting must fail that fixture.
