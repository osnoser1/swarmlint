---
id: process/git-base-ratchet
kind: check
verdict: adopt
applies-to: [typescript, project-specific]
blocking: true
---

## Agent failure it prevents

Agents paying down legacy lint debt edit the same allowance file and create merge conflicts. Start by fixing the findings outright. When the existing debt makes that impractical, use Git history as the comparison point so each change can lower the allowance by fixing source.

## Configuration

Copy [the reference check](../../tools/ratchet.ts) with its sibling `git.ts` and `diagnostic.ts` helpers into `tools/` and install the pinned Oxlint dependency. From the repository root, run:

```sh
node tools/ratchet.ts --base origin/main --rule no-debugger
```

In PR CI, pass the event's target commit SHA as `--base` and check out the actual PR head with full history. The check compares committed sources at `git merge-base <base> HEAD` and `HEAD`. Use a native, file-local Oxlint rule by name. The reference scans changed regular JS and TS files in isolated temporary directories with the same single-rule configuration and one thread. A new or renamed path starts at zero. A deleted path has no current findings. After an improvement lands, future branches based on that commit inherit the lower count.

## Message contract

Exit 1 with one line per regressing file. Include the path, the location and message of the first surplus finding, the surplus count, and the source fix. Success is silent. Setup or scan failures exit 2. Use `git fetch --unshallow` in a shallow checkout. Fetch the intended target ref or correct `--base` when it cannot be resolved.

## Evidence

A sibling repo's PR #1115 applied a comparison against Git history after an audit of 200 PRs found 37 cross-package imports, 279 re-exports across 92 app indexes, and 43 oversized tests. The follow-up commit c97fc27dc moved the check out of package lint because shallow checkouts lacked the comparison base. A sibling repo's PR #814 attributed 6 of 10 recent merge-queue conflict ejections to a shared baseline.

## Cost

The opt-in check launches Oxlint up to twice and materializes only changed sources. It needs no tracked allowance files. On a local fixture with 20 changed TypeScript files, the median of seven runs was 0.19 s wall time (range 0.19–0.21 s). The passing run emitted zero bytes. A one-file regression emitted one 156-byte line.

## Exceptions

Use [per-file baseline fragments](per-file-baseline-fragments.md) only if a comparison against Git history is unavailable and violations cannot be fixed outright. For rules that depend on imports, types, or repository configuration, run the same pinned policy and dependencies over both complete snapshots.

### Bypass

Counting occurrences of each `(file, rule, message)` prevents fixing a different finding in the same file from masking a new one. Inline suppressions, weakened policy, and removal of required code can hide findings. Protect the CI invocation and the checker through review, enforce suppression policy independently, and keep behavior tests for required code. A count cannot distinguish an exchange of two findings with the same fingerprint.
