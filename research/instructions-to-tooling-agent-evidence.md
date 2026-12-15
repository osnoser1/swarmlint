# Instructions to tooling: agent evidence

## Questions and method

The study examined when repeated instructions benefit from deterministic guards
or enabling tools. It combined observational histories, command traces, PR and
CI records, and local replays across sibling repositories and Swarmready. An
independent verification reconstructed selected comparisons from diffs, archived
records and traces, and replayed timing-rule selectors on public
[T3 Code](https://github.com/pingdotgg/t3code) snapshots. The observations are
not randomized experiments; a tool invocation, a blocked attempt and an actual
external effect are different outcomes.

## Results

In sibling repo #3, PR #166 introduced per-change release fragments; this
coincided with a drop in non-release PRs editing a shared manifest from 75/88 to
2/259. First-parent diffs include merges and exclude release subjects. This
measures edit concentration, not conflicts avoided.

In sibling repo #1, PR #1248 introduced a commit-time check for a
repository-specific type list; this coincided with 13/441 versus 1/258 late
rejections, using PR creation dates and the actual hook merge cut. Two pre-hook
cases have disputed diagnostic attribution; verified queue ejections alone were
11/441 versus 1/258 (p = 0.065, not statistically significant). The post-hook PR
carried a commit authored before the hook merged. Git hooks also need a required
CI or queue counterpart because they can be bypassed.

In sibling repo #1, a landing CLI coincided with raw merge command use in 13/16
versus 0/253 sessions. Android QA tooling coincided with boot-wait commands in
10/71 versus 0/30 threads. Worktree setup had errors in 7/431 sessions versus
48/674 using raw worktree add. Paths and sessions were selected, so these
comparisons do not isolate the tools' causal effects. In the same post-cut
window with the same model, the hooked repo had 0/67,007 unblocked
process-signal command matches and 0/31,661 polling matches versus 17/24,720 and
26/5,523 in unhooked sibling repo #2. These are command matches, not confirmed
external effects, and repository differences remain. These landing-CLI and hook
figures come from the study's executed-command recount; an independent
verification with wider detectors found 4/9 versus 1/112 sessions for the
landing CLI, 1/78,146 post-cut process-signal matches with no confirmed signal
sent, and 1/41,300 raw post-cut polling matches, a false positive from an
unrelated loop.

In sibling repo #1, over 550 custom lint diagnostics appeared in 26,850 live
runs; 188/194 resolved hits were fixed without suppression. This selected set
is not a false-positive rate. A required PR-section check had 0/529
non-compliant PRs versus 69/109 under a Swarmready advisory. Before Swarmready
PR #273, 11/250 CI runs failed fast checks omitted from the documented command
and 0/250 failed `pnpm check`; all 11 observed failures were in omitted checks.
The cross-repository comparison and historical samples are observational.

The T3 Code replay found zero unsuppressed hits one week after rollout for
several scoped timing rules, including
[#22564](https://github.com/pingdotgg/t3code/pull/22564) and
[#22562](https://github.com/pingdotgg/t3code/pull/22562). The rollout included
fixture migrations, changing scope and explicit exceptions; snapshots do not
measure rejected changes in PR branches. Its context-budget workflow was not a
required merge check, and a stale-base comparison caused false alarms
([#40022](https://github.com/pingdotgg/t3code/issues/40022),
[#40035](https://github.com/pingdotgg/t3code/pull/40035)).

## Cost and limits

Five interleaved single-thread runs per arm with Oxlint 1.97.0 on 135 Swarmready
files measured medians of 248.1 ms without custom rules and 447.9 ms with the
syntax-only preset, a +199.8 ms delta. Both arms disabled type checking. A
separate replay on 1,617 T3 Code test files measured +3.641 s. Neither benchmark
predicts every repository's lint cost. The study reports narrow-rule maintenance
in 0.8–1.1% of PRs. In sibling repo #3, stateful CLI gates had 83/353 (23.5%)
merged PRs for gate/tool fixes and 22/433 (5.1%) manual overrides. These
project-specific observations do not establish general rates or a count of false
positives.

The retrospective sample was curated, not exhaustive. The corrected comparison
of 54 retrospective PRs is statistically inconclusive and cannot establish a
causal effect: intervention types were selected for different problems, and
follow-up opportunities were unequal. Trace detectors can miss commands or
classify attempts without proving an external effect. Model, harness, workload
and team practices also changed over time. Replay scope, suppressions, selection
and migration confound the lint observations. Measure local coverage, failure
rates, runtime and maintenance before broadening any rule.
