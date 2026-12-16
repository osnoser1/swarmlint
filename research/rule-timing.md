# Reproduce a catalog rule timing

For a paired wall-time claim in a catalog rule's Cost section, cite the
`research:rule-timing` output. Record the full measured Git SHA, the control
config and target rule setting on each side, and the emitted command. Report the
paired median and range along with the pair count, Node version, and Oxlint
version. The delta is toggled minus control, even when the toggle disables the
rule. If the range crosses zero, say so.

From a clean checkout of the cited SHA, prepare the pinned dependencies with
`pnpm install --frozen-lockfile`. Run `pnpm build` if the config uses the built
plugin, including the `strict` preset. Run the command from the swarmready root.

```sh
pnpm --silent research:rule-timing import/no-cycle --config .oxlintrc.json --pairs 9
```

Use `--dir` to select the measured Git checkout or subdirectory. The default
control is its `.oxlintrc.json`. Use `--config` for another tracked JSON or JSONC
config, or repeat `--preset` to extend named presets in order. Keep configuration
inputs and project sources at the cited revision, with the same frozen
dependencies. Use `--options` with a JSON object to enable a rule with custom
options. The control config provides any required plugins and type-aware
settings. Choose a config without file overrides for the measured rule.

The command uses the locally installed pinned Oxlint and never installs
dependencies. Both sides use one thread, the same sorted tracked lintable files,
and the same config precedence with nested config discovery disabled. A warm-up
pair is discarded, then the order alternates per pair. Wall time includes Oxlint
startup, type resolution when enabled, and diagnostic output. The result is one
JSON line. Use the reported range to show how much the individual differences
varied on the measurement host.
