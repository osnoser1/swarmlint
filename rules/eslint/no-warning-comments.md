---
id: eslint/no-warning-comments
kind: lint
verdict: discourage
applies-to: [javascript, typescript]
blocking: false
---

## Agent failure it prevents

An agent leaves an untracked TODO or FIXME where other contributors read it as an accepted gap.

No measured incident shows this failure, so the catalog does not block on it.

## Configuration

The following is the previous opt-in setting. Copy its rule value under `rules` in `.oxlintrc.json` if a local measurement justifies it.

```json oxlint
{
  "rule": "error"
}
```

## Message contract

Name the marker. Finish the work or record it in a tracked issue and reference it with wording such as `Tracked in #1234`.

## Evidence

[Oxlint rule reference](https://oxc.rs/docs/guide/usage/linter/rules/eslint/no-warning-comments).

[t3code's comment rule](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/oxlint-plugin-t3code/rules/no-low-value-comments.ts) requires task markers to point to a tracked issue. Oxlint's text matcher applies a simpler policy. Use it where the repository keeps issue references in ordinary prose.

The [incident search](../../research/lint-incident-evidence.md) found no defect this rule caught or would have caught in three sibling repos.

## Cost

Oxlint 1.97.0 reported 0 diagnostics with default options at agent-orchestration `92b121a` with the rule enabled over the [engine configuration](https://github.com/swarm-ax/agent-orchestration/blob/92b121ae514b77c825a607b153b11e41a030df85/engine/.oxlintrc.json).

Isolated runtime for this rule was not measured. The 42-rule overlay showed no stable timing difference: paired medians were +18.0 ms and −3.3 ms across two runs with the engine dependencies installed, with 11 pairs per run. See the [engine overlay benchmark](../../research/engine-rule-overlay-timings.md) for the reproduction and the dependency-free comparison.

Oxlint 1.97.0 reported 1 or 2 diagnostics per sibling repo.

## Exceptions

The native rule matches comment text and does not validate issue references. Use ordinary prose with the relevant issue when deferred work needs an in-code reference.

## Bypass

Track open work in a linked issue with a completion condition. Review comment deletions against the unresolved work they described.
