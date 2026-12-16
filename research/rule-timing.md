# Reproduce a catalog rule timing

For a paired wall-time claim in a catalog rule's Cost section, cite the
`research:rule-timing` output. Record the full measured Git SHA, the control
config and target rule setting on each side, and the emitted command. Report the
paired median and range along with the pair count, Node version, and Oxlint
version. The delta is toggled minus control, even when the toggle disables the
rule. If the range crosses zero, say so.

Prefer a measured SHA reachable from the default branch. If a squash merge left
the cited revision in the pull request history, fetch that history first with
`git fetch origin pull/<N>/head`, replacing `<N>` with the cited PR number. Then
check out the full cited SHA.

From that clean checkout, prepare the pinned dependencies with
`pnpm install --frozen-lockfile`. If the config uses the built swarmready plugin,
including the `node-cli` or `strict` preset, run `pnpm build` in the measured
checkout. The timer rejects a missing build or one older than its build inputs.
Run the command from the swarmready root.

```sh
pnpm --silent research:rule-timing import/no-cycle --config .oxlintrc.json --pairs 9
```

Use `--dir` to select the measured Git checkout or subdirectory. For another
repository or worktree, the output records `toolSha` for the swarmready checkout
and `sha` for the measured checkout. If `toolDirty` is true, rerun from a clean
swarmready checkout before citing the result. Check out both revisions and replace
`<measured-checkout>` in the emitted command with the path to the measured root.
The default control is its `.oxlintrc.json`. Use `--config` for another tracked
JSON or JSONC config, or repeat `--preset` to extend named presets in order.
Keep configuration inputs and project sources at the cited revision, with the
same frozen dependencies. Use `--options` with a JSON object to enable a rule with custom
options. The control config provides any required plugins and type-aware
settings. Choose a config without file overrides for the measured rule.

The command uses the locally installed pinned Oxlint and never installs
dependencies. Both sides use one thread, the same sorted tracked lintable files,
and the same config precedence with nested config discovery disabled. If the
explicit paths exceed the OS argument limit, the timer verifies that both configs
select the same tracked lintable files when walking the directory. Traversal can
follow symlinks or skip force-added ignored files. If the file sets differ, the
error names the first path added or skipped and directs you to a smaller `--dir`.

The timer discards a warm-up pair, then alternates the order per pair. Wall time
includes Oxlint startup, type resolution when enabled, and diagnostic output.
The result is one JSON line. Use the reported range to show how much the
individual differences varied on the measurement host.
