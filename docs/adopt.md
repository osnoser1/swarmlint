# Adopt swarmready

Use Node.js 22.17 or later and a project `tsconfig.json`. Install the plugin and its Oxlint peers with one of these commands. The presets enable type-aware lint, which uses the `tsrs` runner.

```sh
pnpm add -D @osnoser1/swarmready@0.1.0 oxlint@~1.97.0 @oxlint/plugins@~1.97.0 tsrs@7.1.0-rc.3
```

```sh
npm install -D @osnoser1/swarmready@0.1.0 oxlint@~1.97.0 @oxlint/plugins@~1.97.0 tsrs@7.1.0-rc.3
```

Use `base` for TypeScript projects. Add this to the project's `.oxlintrc.json`:

```json
{
  "extends": ["./node_modules/@osnoser1/swarmready/presets/base.json"],
  "ignorePatterns": ["**/node_modules/**"]
}
```

For a Node.js CLI or library, use `node-cli` to include the Node-specific rules:

```json
{
  "extends": ["./node_modules/@osnoser1/swarmready/presets/node-cli.json"],
  "ignorePatterns": ["**/node_modules/**"]
}
```

Both presets load the swarmready plugin and change three options project-wide. Set overrides in your own config's `options` object.

| Preset option                            | Effect                                                               | Override                                                                                      |
| ---------------------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `typeAware: true`                        | Runs lint rules that use TypeScript types.                           | Set `typeAware` to `false` if the project lacks a compatible TypeScript setup.                |
| `respectEslintDisableDirectives: false`  | Oxlint ignores existing `eslint-disable` directives for suppression. | Set `respectEslintDisableDirectives` to `true` if you need those directives during migration. |
| `reportUnusedDisableDirectives: "error"` | Fails lint on unused disable directives.                             | Set `reportUnusedDisableDirectives` to `"off"` to turn off this check.                        |

## Measure and migrate

1. Run the preset from the package directory and record the diagnostic counts per rule and the elapsed time. Run the same measurement with the current configuration for comparison. The JSON output contains the diagnostics even when lint exits with failures.

   ```sh
   time pnpm exec oxlint --deny-warnings --format json
   ```

   ```sh
   time npm exec -- oxlint --deny-warnings --format json
   ```

2. Fix existing violations outright when practical. If the volume makes that impractical, roll out by package or rule. Use a baseline only when pre-existing debt would otherwise block adoption. Mirror the source path with one fragment per file, for example `.lint-baseline/src/parse.ts.json` containing `{"eslint/complexity": 2}` for two existing diagnostics in `src/parse.ts`. Have CI reject counts above the existing allowance, shrink allowances as violations are fixed, and take the lower value on merge conflict. Remove a fragment when the file passes or is deleted, and move it with a rename. For function-specific allowances, give each declaration a unique identity and use source positions to distinguish anonymous functions. The [baseline catalog entry](../rules/process/per-file-baseline-fragments.md) describes the policy. Implement enforcement in your consumer tooling.
3. Add your local `jsPlugins`, `rules`, and `overrides` alongside `extends` in the same config. Keep repo-specific rules local. Compare options and file scopes before removing a duplicate. Propose reusable rules using the issue outline below. A temporary local rule can cite the upstream issue until a release covers it.
4. Give every inline suppression a reason and narrow its scope to the affected rule and line. Policy rules cannot be suppressed. The catalog lists the [suppression reason](../rules/swarmready/require-suppression-reason.md) and [policy protection](../rules/swarmready/no-policy-suppression.md) requirements.
5. Run lint in CI after installing the lockfile's dependencies. From a package script, use `oxlint --deny-warnings`. In a shell, use the matching package manager:

   ```sh
   pnpm exec oxlint --deny-warnings
   ```

   ```sh
   npm exec -- oxlint --deny-warnings
   ```

## Keep the lint toolchain together

In `.github/dependabot.yml`, put all three packages in the same npm update group. The preset's Oxlint peer range is `~1.97.0`, so review peer compatibility when upgrading.

```yaml
version: 2
updates:
  - package-ecosystem: npm
    directory: /
    schedule:
      interval: weekly
    cooldown:
      default-days: 7
    groups:
      oxlint:
        patterns:
          - oxlint
          - "@oxlint/plugins"
          - "@osnoser1/swarmready"
```

## Report a false positive or propose a rule

Open a [swarmready issue](https://github.com/osnoser1/swarmready/issues/new) with the rule ID, preset, tool versions, minimal configuration and source file, exact command, and expected and actual diagnostics. For a new rule, describe the failure it prevents, its scope, the diagnostic and suggested repair, and measured violation count or runtime cost. Use the [catalog entry template](../rules/_template.md) to organize the evidence.
