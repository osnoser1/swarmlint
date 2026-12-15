---
id: process/instructions-to-tooling
kind: template
verdict: adopt
applies-to: [any]
blocking: false
---

## Agent failure it prevents

Agents drop recurring prose-only rules as context grows, guess repo-specific
conventions (such as a custom commit type list) that cannot be inferred from
pretraining, improvise fragile multi-step shell sequences when no enabling CLI
exists, skip fast local checks omitted from the single documented pre-commit
command, and miss non-blocking advisories or non-required CI jobs that leave a
pull request mergeable.

## Configuration

Convert a recurring deterministic rule or repeated multi-step workflow from
prose to tooling **only** when it satisfies five conditions: (1) a clear
enforcement or invocation point, (2) audited coverage and escape paths across
active harnesses and branch protection, (3) a narrow, replay-tested scope,
(4) one-line actionable diagnostics, and (5) a measured runtime and maintenance
budget. Treat **Guard**, **Capability**, and **Supporting** forms separately:

- **Capability (make the correct path the easy path):** provide single-entry
  CLIs, environment setup hooks, or per-change generators/fragments for
  frequently repeated multi-step workflows (worktree creation and teardown with
  background resource reaping, emulator/simulator launch and leasing, reusable
  app-test flows, PR landing queues, and release fragments). Measure uptake,
  manual fallback, and error rates per comparable opportunity.
- **Guard (block recurring or irreversible failures at the right point):**
  - _Harness pre-tool hook (`exit 2`):_ for shared-host or irreversible runtime
    hazards (name-based process kills, unbounded GitHub polling, raw device UI
    commands). Install across every active agent harness and keep opt-outs out
    of agent-modifiable inline command arguments.
  - _Git commit-time or pre-push hook:_ for early feedback on repo-specific
    vocabularies (such as a restricted Conventional Commit type list) and
    cheap local invariants, paired with a required CI or queue check.
  - _Focused blocking AST lint rule:_ for recurring source-level conventions
    decidable with a small, reasoned exception set. Replay on representative
    diffs before broadening scope, measure the paired lint-time delta, and pair
    with an anti-suppression rule.
  - _Required CI or merge-queue check:_ for repository invariants that must not
    land on the default branch. Verify that branch protection actually requires
    the check and compares against the pull request's true base.
  - _Single-command local wrapper:_ bundle every fast CI contract check into
    the sole pre-commit command documented in `AGENTS.md`.
- **Supporting forms and prose cleanup:** templates, declarative config, and
  actionable diagnostics expose the supported path without counting as
  independent enforcement. Run an explicit cleanup pass to delete prose made
  redundant by the tool; prose does not shrink automatically on conversion.

## Message contract

Stay silent on success, except where a compact one-line receipt is part of an
enabling command's interface. On failure, emit one actionable line naming the
rule or resource, the failing location or command, and the admissible
alternative or exact repair command (for example:
`check(<rule>): <path>:<line>: <violation>. Run <exact-command> or use <admissible-alternative>.`).

## Evidence

The [study summary](../../research/instructions-to-tooling-agent-evidence.md)
reports observational comparisons and their limits. In a sibling repo #166,
non-release edits to a shared manifest fell from 75/88 PRs to 2/259 after
per-change fragments were introduced. This measures edits, not avoided
conflicts. In sibling repo #1248, late commit-type rejections fell from 13/441
to 1/258 PRs; two earlier cases rest on disputed diagnostic evidence and the
post-change case carried a pre-hook commit. Verified queue ejections alone were
11/441 versus 1/258. These observations are not randomized.

In [T3 Code](https://github.com/pingdotgg/t3code), a replay found no
unsuppressed hits for several timing rules one week after rollout; fixture
migrations accompanied the rules, so the replay does not isolate their effect.
A separate context-budget workflow failed CI but was not a required merge
check. These cases support narrow enforcement with verified coverage rather
than indiscriminate conversion.

## Cost

A paired Oxlint 1.97.0 benchmark of the Swarmready syntax-only preset on 135
files measured median single-thread runtime of 248.1 ms without custom rules
and 447.9 ms with them: **+199.8 ms**, over five interleaved runs per arm.
Type checking was disabled in both arms. A separate T3 Code replay measured
+3.641 s on 1,617 test files. Costs depend on scope and implementation; budget
maintenance and false positives as well as runtime before adoption.

## Exceptions

Discourage conversion and keep guidance in concise prose (or an on-demand
skill) in four cases:

1. **Judgment and trade-offs:** review taste, architectural trade-offs, or
   prioritization that cannot be decided deterministically without high
   false-positive rates.
2. **Low-failure generic conventions and concise CLI defaults:** purely generic
   pretraining-aligned syntax with no repo-specific restriction (`<1%`
   pre-merge failures and cheap reversal) or a one-line default flag on an
   already-adopted CLI.
3. **Non-blocking advisories (`exit 0`) and non-required CI jobs:** use only as
   time-boxed shadow rollouts with a planned cutover to required enforcement.
4. **Stateful multi-step CLI workflow gates** that reconstruct distributed
   state across threads and rebases without an explicit net-cost budget.

## Bypass

Audit harness coverage and command-level opt-outs, pair bypassable Git hooks
with required CI, test suppressions, and verify that CI compares against the
PR base. Pair optional teardown commands with resource reaping and strip HTML
comments before checking PR sections. Use the related guidance for
[command guards](agent-command-guards.md), [local gates](fast-gates-local.md),
[actionable diagnostics](agent-readable-diagnostics.md),
[fragments](changelog-fragments.md), and [independent registration](no-central-lists.md).
