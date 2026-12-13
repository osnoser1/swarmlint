---
id: oxlint/report-unused-disable-directives
kind: lint
verdict: adopt
applies-to: [javascript, typescript]
blocking: true
---

## Agent failure it prevents

An agent fixes a violation but leaves its disable directive behind. A future violation can then be masked by an outdated exception.

## Configuration

```json oxlint
{
  "options": {
    "reportUnusedDisableDirectives": "error"
  }
}
```

Set `"reportUnusedDisableDirectives": "error"` under `options` in `.oxlintrc.json`.

## Message contract

Name the directive location and the unused rule. Remove the unused rule name, or remove the entire directive if it still suppresses nothing.

## Evidence

[Oxlint inline ignore comments](https://oxc.rs/docs/guide/usage/linter/ignore-comments.html). [t3code suppression cleanup](https://github.com/pingdotgg/t3code/pull/53486).

## Cost

t3code removed 71 unused suppressions during its format migration. The engine report found no existing directives in the snapshot and did not run this option independently.

Enabling only this option gave a 138 ms median versus 134 ms for the base config over 11 interleaved runs. Oxlint reports elapsed time for the run and gives this option no separate timing row. Measurements used Oxlint 1.97.0 with `--type-aware --debug timings` on `92b121a`. Run-to-run variation exceeds these differences.

## Exceptions

Remove stale directives. Preserve other rule names on a directive only when each still suppresses an intended diagnostic.
