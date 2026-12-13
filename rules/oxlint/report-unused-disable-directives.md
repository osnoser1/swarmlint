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

Set `"reportUnusedDisableDirectives": "error"` under `options` in `.oxlintrc.json`.

## Message contract

Name the directive location and the unused rule. Remove the unused rule name, or remove the entire directive if it still suppresses nothing.

## Evidence

[Oxlint inline ignore comments](https://oxc.rs/docs/guide/usage/linter/ignore-comments.html). [t3code suppression cleanup](https://github.com/pingdotgg/t3code/pull/53486).

## Cost

t3code removed 71 unused suppressions during its format migration. The engine report found no existing directives in the snapshot and did not run this option independently. Lint runtime delta: not measured.

## Exceptions

Remove stale directives. Preserve other rule names on a directive only when each still suppresses an intended diagnostic.
