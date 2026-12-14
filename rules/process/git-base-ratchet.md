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

Copy these files from this repository, preserving their paths:

<!-- ratchet-copy-files -->

```text
tools/ratchet.ts
tools/git.ts
tools/diagnostic.ts
tools/ratchet-suppressions.ts
packages/swarmready/src/rule-id.ts
packages/swarmready/src/suppression.ts
```

Install the pinned Oxlint and `@oxlint/plugins` dependencies. From the repository root, run:

```sh
node tools/ratchet.ts --base origin/main --rule no-debugger
```

In PR CI, pass the event's target commit SHA as `--base` and check out the actual PR head with full history. The check compares committed sources at `git merge-base <base> HEAD` and `HEAD`. Use a native, file-local rule from ESLint, Unicorn, TypeScript, or Oxc. The reference checks the name against `oxlint --rules --format=json` before scanning changed regular JS, TS, `.vue`, `.svelte`, and `.astro` files in isolated temporary directories with one thread. Both snapshots use Oxlint’s default options for the selected rule. The isolated scan ignores the repository’s `.oxlintrc` settings. A new or renamed path starts at zero. A deleted path has no current findings. After an improvement lands, future branches based on that commit inherit the lower count. For `max-lines`, an oversized file can shrink toward Oxlint’s default limit and may not grow above its line count at the merge base.

## Message contract

Exit 1 with one line per regressing file. Include the path, the location and message of the first surplus finding, the surplus count, and the source fix. A passing scan is silent unless it reports a removed path with existing debt. Setup or scan failures exit 2. An invalid `--rule` names the rule and points to `oxlint --rules`. For each unscannable file, repair the syntax or use a supported source path in the reported revision. Use `git fetch --unshallow` in a shallow checkout. Fetch the intended target ref or correct `--base` when it cannot be resolved.

## Evidence

A sibling repo's PR #1115 applied a comparison against Git history after an audit of 200 PRs found 37 cross-package imports, 279 re-exports across 92 app indexes, and 43 oversized tests. The follow-up commit c97fc27dc moved the check out of package lint because shallow checkouts lacked the comparison base. A sibling repo's PR #814 attributed 6 of 10 recent merge-queue conflict ejections to a shared baseline.

## Cost

The opt-in check runs a rule lookup, a one-file activation probe, and up to two lint passes on changed sources. It needs no tracked allowance files. Median wall time over seven runs on Node 26.15.0: 0.33 s for 20 changed TypeScript files, 0.48 s for 120 changed files, and 0.46 s for 110 regressing files. The pre-review head took 0.23 s, 0.31 s, and 0.31 s on the same fixtures. Passing runs emitted zero bytes. One deliberately regressing file emitted one 156-byte line.

## Exceptions

Use [per-file baseline fragments](per-file-baseline-fragments.md) only if a comparison against Git history is unavailable and violations cannot be fixed outright. For rules that depend on imports, types, or repository configuration, run the same pinned policy and dependencies over both complete snapshots.

### Bypass

Counting occurrences of each `(file, rule, normalized message)` distinguishes different diagnostic text in the same file. Quoted identifiers are normalized, so a rename does not add a finding, but fixing one finding and introducing another with the same normalized message can pass. Review changes to existing findings as well as the count. Syntax diagnostics retain their full messages. For `max-lines`, the fingerprint is the file and rule, and the comparison uses the count reported by Oxlint. The check counts named or blanket Oxlint and ESLint disable directives separately from lint findings. Replacing a finding with a new directive therefore still fails. It reports one informational line per removed path with findings or directives at the merge base, including the old side of a rename. Review those lines against the behavior tests and protect the CI invocation and checker through review. A count cannot distinguish an exchange of two findings with the same fingerprint.

An existing block disable can hide additional findings within its scope: Oxlint honors the directive in both snapshots, while the unchanged directive count does not increase. With Oxlint 1.97.0, a base file containing `/* oxlint-disable no-debugger */` and one `debugger;` still passed silently after two more `debugger;` statements were added (exit 0, 312 ms). Its `--help` lists no option to ignore inline disable directives. Reviewers must search touched source files for existing `/* oxlint-disable` and `/* eslint-disable` directives, including scoped blocks, and inspect changes within their scope for findings the selected rule would report. Removing a directive and fixing the underlying findings closes this gap.
