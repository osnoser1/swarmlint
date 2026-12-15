---
id: process/oxlint-config-ratchet
kind: check
verdict: adopt
applies-to: [git, oxlint]
blocking: true
---

## Agent failure it prevents

A PR can weaken an Oxlint rule in configuration while the source still passes lint. A Git comparison catches the configuration change as part of the PR and lets reviewers approve exceptions individually.

## Configuration

Run `pnpm exec swarmready-config-ratchet --base <target-ref>` against a committed PR head in CI. See [adoption and exception fragments](../../docs/adopt.md#keep-oxlint-policy-from-weakening) for selecting the JSON config, declaring protected rules, and approving an exception.

## Message contract

Exit 0 silently on success. Exit 1 with one line per weakening, including the config path, change, exact JSON array for the exception, and admissible repair. Exit 2 for setup errors with one line naming the repair. Fetch the target's Git history when the base is unavailable.

## Evidence

[Swarmready #277](https://github.com/swarm-ax/swarmready/issues/277) reproduced three configuration changes that passed ordinary lint and the rule probes: a new disabling override, an added ignore pattern, and a removed protected rule. The process fixtures exercise these cases, error-severity drops, and exact-match approvals against real Git commits.

## Cost

On this repository with Node 26.15.0 and Oxlint 1.97.0, the compiled CLI ran in a median 60.3 ms over 11 warm runs and printed zero bytes. Oxlint `--print-config` took 105.1 ms for one snapshot. Reading Git blobs avoids loading JavaScript plugins or building their entry points for both revisions.

## Exceptions

Put intended weakenings in reviewed configuration with one new exact-match fragment per change. An existing fragment grants no permission to a later PR.

## Bypass

The check compares explicit rule severities and protected-rule membership in the selected JSON config and its extensions. Each override is compared by its literal file glob and exclusion set. It does not evaluate overlap between different globs, JavaScript or TypeScript configs, separately discovered configs, categories, plugin settings, inline directives, or external ignore files. Keep normal lint and [no-policy-suppression](../swarmready/no-policy-suppression.md) in CI and review changes to those other inputs. Compare installed preset upgrades separately, or track their configuration in Git.
