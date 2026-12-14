---
id: process/fix-flaky-test-procedure
kind: template
verdict: adopt
applies-to: [tests]
blocking: false
---

## Agent failure it prevents

Agents can turn a flaky failure into a green retry by skipping coverage or
relaxing an assertion, timeout, or retry limit while the underlying race
persists.

## Configuration

1. Read the linked failed attempts and identify the first failing test or setup
   step and the behavior it depends on.
2. On the published base commit, repeat the failing selection with retries
   disabled. Record the SHA, command, environment, trigger, and failures out
   of executions. Reproduce worker counts, ordering, or contention when they
   matter. Report a passing baseline as inconclusive.
3. Fix the owning fixture, helper, test, or product code. Keep the exercised
   behavior and its assertions. Use an explicit readiness event, injected
   clock, or isolated resource when relevant.
4. Repeat the same selection, conditions, and number of executions on the
   fix. Report both rates and link the issue and failed job.
5. If the pattern is mechanically detectable, add or extend a check with
   fixtures for a violating and a valid case. Otherwise document a review
   example next to the test's owning guidance.

## Message contract

Name the test and missing evidence or unsafe timing pattern. Ask for the
matching retry-free base and branch commands and counts, or give the concrete
replacement for the timing pattern.

## Evidence

A sibling repo's procedure audit found 12 queue reruns in 10 days; its shared
flaky-test issue still had no comments (PR #833). Another sibling repo's
PR #579 fixed four classes of flakes identified by CI history
and stress runs, pairing fixes with lint rules. Another sibling repo's PR #815
attributed 14% of failed CI minutes to flakes and counted 44 test files with
fixed sleeps. t3code's timing rules also target real-time waits, polling
loops, and timeout or skip changes. [t3code #53201](https://github.com/pingdotgg/t3code/pull/53201) replaced a production loop of 1,000 `setImmediate` iterations with a completion signal; [#22564](https://github.com/pingdotgg/t3code/pull/22564) migrated 31 test files to wait for milestones.

## Cost

The sibling procedure measures 31 lines and 2,495 bytes in its validation
runbook. Paired trials run the selection `2 × N` times, with `N` the chosen
repeat count per revision. For a 15 s selection and 20 repeats
per revision, an illustration is 10 minutes of serial test execution; this
is a calculation, not a measured duration. Measure the
selection first and use the smallest set that preserves the trigger. The
procedure adds zero runs to ordinary validation.

## Exceptions

For a failure tied to an unavailable environment, document what could not be
reproduced and keep the comparison inconclusive. A temporary quarantine uses
the repository's existing issue-linked quarantine policy.

## Bypass

Compare test names and execution counts as well as rates. Review the diff
for deleted tests, weaker assertions, sleeps, relaxed timeouts, or newly
enabled retries. A green result with reduced coverage fails the comparison.
