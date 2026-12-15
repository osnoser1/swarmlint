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

Decision order: Is the rule deterministic and does the failure recur? If not,
keep judgment or low-failure guidance in prose (see Exceptions). For a repeated
multi-step workflow, consider a Capability. For a deterministic failure, choose
a Guard at an effective enforcement point. Audit bypasses and coverage, then
select a form only if its cost and maintenance budget are acceptable.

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

For teardown capabilities and reaping, see [worktree retirement](worktree-retire-command.md)
and [owned resources](worktree-owned-resources.md).

## Message contract

Stay silent on success, except where a compact one-line receipt is part of an
enabling command's interface. On failure, emit one actionable line naming the
rule or resource, the failing location or command, and the admissible
alternative or exact repair command (for example:
`check(<rule>): <path>:<line>: <violation>. Run <exact-command> or use <admissible-alternative>.`).

## Evidence

The [study summary](../../research/instructions-to-tooling-agent-evidence.md)
reports observational comparisons and their limits; none is randomized.

- **Capabilities:** in sibling repo #1, PR #533's landing CLI coincided with
  raw merge commands in 13/16 versus 0/253 sessions. PR #1072's Android QA
  tooling coincided with manual boot-wait commands in 10/71 versus 0/30
  threads. Worktree setup sessions had errors in 7/431 versus 48/674 using raw
  worktree add. These are selected sessions or threads, not randomized or
  interchangeable opportunities. In sibling repo #3, PR #166's release
  fragments coincided with non-release edits to a shared manifest falling from
  75/88 to 2/259 PRs: this measures edits, not avoided conflicts.
- **Harness hooks:** in the same post-cut window and with the same model,
  sibling repo #1 with hooks recorded 0/67,007 process-signal command matches
  and 0/31,661 polling matches unblocked versus 17/24,720 and 26/5,523 in
  unhooked sibling repo #2. Detected attempts are not proof of external
  effects; different repositories and undetected commands limit attribution.
  The study's executed-command recount is the source of the landing-CLI and
  hook figures; an independent verification with wider detectors found 4/9
  versus 1/112 sessions for the landing CLI. For the process-signal hook it
  found 1/78,146 post-cut matches, with no confirmed signal sent; for the
  polling hook, 1/41,300 raw post-cut matches, a false positive from an
  unrelated loop.
- **Git hooks:** in sibling repo #1, PR #1248's commit-time check coincided
  with late commit-type rejections falling from 13/441 to 1/258 PRs. Two
  earlier cases have disputed diagnostic attribution and the post-change case
  carried a pre-hook commit. Verified queue ejections alone were 11/441 versus
  1/258 (p = 0.065, not statistically significant).
- **Lint:** in sibling repo #1, custom rules intercepted over 550 diagnostics
  across 26,850 live lint runs; 188/194 resolved hits were fixed without
  suppression. This selected subset does not measure false-positive rates. In
  [T3 Code](https://github.com/pingdotgg/t3code), a replay found no
  unsuppressed hits for several timing rules one week after rollout, alongside
  fixture migrations; it does not isolate the rules' effect.
- **Required CI and local wrapper:** a required PR-section check in sibling
  repo #1 had 0/529 non-compliant PRs versus 69/109 under an exit-zero advisory
  in Swarmready. These are different repositories. Before Swarmready PR #273's
  wrapper, 11/250 CI runs failed fast checks omitted from the documented
  command, while 0/250 failed `pnpm check`; all 11 observed failures were in
  omitted checks. A separate T3 Code context-budget workflow failed CI but was
  not required for merge.

## Cost

A paired Oxlint 1.97.0 benchmark of the Swarmready syntax-only preset on 135
files measured median single-thread runtime of 248.1 ms without custom rules
and 447.9 ms with them: **+199.8 ms**, over five interleaved runs per arm.
Type checking was disabled in both arms. A separate T3 Code replay measured
+3.641 s on 1,617 test files. The study reports narrow-rule maintenance in
0.8–1.1% of PRs, while stateful CLI gates in sibling repo #3 had 83/353 (23.5%)
merged PRs for gate/tool fixes and 22/433 (5.1%) manual overrides. These are
observational project-specific measures, not general rates. The 188/194 clean
fixes above do not establish how many findings were false positives; measure
false positives and maintenance locally as well as runtime.

## Exceptions

Discourage conversion and keep guidance in concise prose (or an on-demand
skill) in four cases:

1. **Judgment and trade-offs:** review taste, architectural trade-offs, or
   prioritization that cannot be decided deterministically without high
   false-positive rates.
2. **Low-failure generic conventions and concise CLI defaults:** purely generic
   pretraining-aligned syntax with no repo-specific restriction and cheap
   reversal, or a concise default flag on an already-adopted CLI. In one
   prose-only window, 0/480 titles failed generic syntax; this does not set a
   universal failure threshold.
3. **Non-blocking advisories (`exit 0`) and non-required CI jobs:** use only as
   time-boxed shadow rollouts with a planned cutover to required enforcement;
   see the 69/109 advisory result above.
4. **Stateful multi-step CLI workflow gates** that reconstruct distributed
   state across threads and rebases without an explicit net-cost budget; see the
   gate-fix and override costs above.

## Bypass

Audit harness coverage and command-level opt-outs, pair bypassable Git hooks
with required CI, test suppressions, and verify that CI compares against the
PR base. Pair optional teardown commands with resource reaping and strip HTML
comments before checking PR sections. Use the related guidance for
[command guards](agent-command-guards.md), [local gates](fast-gates-local.md),
[actionable diagnostics](agent-readable-diagnostics.md),
[fragments](changelog-fragments.md), and [independent registration](no-central-lists.md).
