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

In a sibling repo #166, per-change release fragments coincided with a drop in
non-release PRs editing a shared manifest from 75/88 to 2/259. First-parent
diffs include merges and exclude release subjects. This measures edit
concentration, not conflicts avoided.

In a sibling repo #1248, a commit-time check for a repository-specific type
list coincided with 13/441 versus 1/258 late rejections, using PR creation dates
and the actual hook merge cut. Two pre-hook cases have disputed diagnostic
attribution; verified queue ejections alone were 11/441 versus 1/258. The
post-hook PR carried a commit authored before the hook merged. Git hooks also
need a required CI or queue counterpart because they can be bypassed.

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

Five interleaved single-thread runs per arm with Oxlint 1.97.0 on 135
Swarmready files measured medians of 248.1 ms without custom rules and 447.9 ms
with the syntax-only preset, a +199.8 ms delta. Both arms disabled type checking.
A separate replay on 1,617 T3 Code test files measured +3.641 s. Neither
benchmark predicts every repository's lint cost.

The retrospective sample was curated, not exhaustive. The corrected comparison
of 54 retrospective PRs is statistically inconclusive and cannot establish a
causal effect: intervention types were selected for different problems, and
follow-up opportunities were unequal. Trace detectors can miss commands or
classify attempts without proving an external effect. Model, harness, workload
and team practices also changed over time. Replay scope, suppressions, selection
and migration confound the lint observations. Measure local coverage, failure
rates, runtime and maintenance before broadening any rule.
