---
id: process/deny-dependency-install-scripts
kind: template
verdict: discourage
applies-to: [javascript, typescript, node]
blocking: false
---

## Agent failure it prevents

An agent adds or upgrades a dependency and a routine install runs lifecycle code from it or a transitive package. Local worktrees often share access to the same account and package store, so one approval can affect several tasks.

## Configuration

Keep dependency scripts denied by default and review the smallest required package allowlist with the corresponding dependency change. Use the supported settings for the package manager pinned by the consumer:

- npm 12 uses root `package.json`'s `allowScripts`. Review pending scripts with `npm approve-scripts --allow-scripts-pending` on versions supporting that command. Keep `allow-git` and `allow-remote` disabled unless separately required.
- pnpm 11 and 12 use `allowBuilds` in `pnpm-workspace.yaml`. Approve the particular dependency with `pnpm approve-builds <package>` on supported versions. Older pnpm versions use `onlyBuiltDependencies`.
- Bun uses an explicit `trustedDependencies` list in root `package.json`. An empty list trusts no dependency scripts. Omitting the field uses Bun's built-in trust list.

Reinstall from a clean checkout with the committed lockfile, then run the consumer's normal build and tests. Add an explicit permission only when a required dependency build fails without it.

## Message contract

Name the dependency, exact resolved version, and script. Keep the script denied, or inspect the script and record an approval in the pinned manager's committed policy. Keep the required install, build, and test steps in place.

## Evidence

[Swarmready #78](https://github.com/swarm-ax/swarmready/issues/78) tracks the proposal. [npm's default change](https://blog.github.com/changelog/2026-07-07-npm-install-time-security-and-gat-bypass2fa-deprecation/), [pnpm's build settings](https://github.com/pnpm/pnpm/blob/main/pnpm/docs/settings/build.md#allowbuilds), and [Bun's trust policy](https://bun.sh/docs/pm/lifecycle) describe the package-manager controls.

## Cost

At `4404c1d`, Swarmready's frozen install used one committed `allowBuilds` entry for its pinned Node runtime and zero entries for third-party package scripts. In a local pnpm 12.29.0 fixture, two frozen installs of the same tarball used an exact `allowBuilds` selector. The denied script produced no marker (2.02 s wall time). The approved script produced the marker (1.85 s wall time). These single runs verify the effect of the policy. The timings include package-manager startup and are unsuitable for estimating overhead. Concurrent approval frequency, conflicts in the root policy, and rebuild costs for consumers that need native scripts remain unmeasured. Measure these before recommending a standard blocking policy.

## Exceptions

Use a reviewed dependency-specific entry for an indispensable build script. Keep approvals as narrow as the pinned manager permits.

### Bypass

In a fresh install without global overrides, use an unapproved local fixture whose lifecycle script writes a marker. Assert the marker is absent and the real consumer build still succeeds. Check CI and local install commands for overrides that enable all scripts. A fixture with an approved script should still build, so disabling the install or dropping lifecycle execution globally cannot satisfy both cases.
