# Adopt swarmready

Use Node.js 22.17 or later and a project `tsconfig.json`. The presets enable type-aware lint, which uses the `tsrs` runner.

Exempt `@swarm-ax/swarmready` from your package manager's release-age gate. Tag-triggered releases include provenance (verify with `npm audit signatures`). The workflow uses OIDC trusted publishing, a protected `npm-release` environment, and an admin-only `v*` tag ruleset. See [the release workflow and setup](../RELEASING.md).

For pnpm, add the package to `minimumReleaseAgeExclude` in `pnpm-workspace.yaml`. [pnpm settings](https://pnpm.io/settings/dependency-resolution#minimumreleaseageexclude)

```yaml
minimumReleaseAgeExclude:
  - "@swarm-ax/swarmready"
```

For Bun, add the package to `minimumReleaseAgeExcludes` in the `[install]` section of `bunfig.toml`. [Bun settings](https://bun.com/docs/runtime/bunfig#install-minimumreleaseageexcludes)

```toml
[install]
minimumReleaseAgeExcludes = ["@swarm-ax/swarmready"]
```

Install the plugin with an exact version and use [grouped Dependabot updates](#keep-the-lint-toolchain-together) to bump the pin automatically.

```sh
pnpm add -DE @swarm-ax/swarmready@0.2.0 oxlint@~1.97.0 @oxlint/plugins@~1.97.0 tsrs@7.1.0-rc.3
```

```sh
npm install --save-dev --save-exact @swarm-ax/swarmready@0.2.0 oxlint@~1.97.0 @oxlint/plugins@~1.97.0 tsrs@7.1.0-rc.3
```

Use `base` for TypeScript projects. Add this to the project's `.oxlintrc.json`:

```json
{
  "extends": ["./node_modules/@swarm-ax/swarmready/presets/base.json"],
  "ignorePatterns": ["**/node_modules/**"]
}
```

For a Node.js CLI or library, use `node-cli` to include the Node-specific rules:

```json
{
  "extends": ["./node_modules/@swarm-ax/swarmready/presets/node-cli.json"],
  "ignorePatterns": ["**/node_modules/**"]
}
```

Keep the explicit `node_modules` ignore in the consumer config. Oxlint 1.97 does not inherit `ignorePatterns` from extended configs. When `.gitignore` leaves `node_modules` unexcluded, Oxlint can scan installed dependencies with any package manager.

Both presets load the swarmready plugin and change three options project-wide. Set overrides in your own config's `options` object.

| Preset option                            | Effect                                                               | Override                                                                                      |
| ---------------------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `typeAware: true`                        | Runs lint rules that use TypeScript types.                           | Set `typeAware` to `false` if the project lacks a compatible TypeScript setup.                |
| `respectEslintDisableDirectives: false`  | Oxlint ignores existing `eslint-disable` directives for suppression. | Set `respectEslintDisableDirectives` to `true` if you need those directives during migration. |
| `reportUnusedDisableDirectives: "error"` | Fails lint on unused disable directives.                             | Set `reportUnusedDisableDirectives` to `"off"` to turn off this check.                        |

In both modes, the suppression guards inspect `oxlint-disable` and `eslint-disable` directives. Oxlint 1.97 can suppress the underlying rule's diagnostic when it honors a directive. The guards report disallowed directives at the end of the file, outside the disable ranges, and include each directive's line and column in the message.

## pnpm workspaces

Install the tooling at the workspace root:

```sh
pnpm add -DEw @swarm-ax/swarmready@0.2.0 oxlint@~1.97.0 @oxlint/plugins@~1.97.0 tsrs@7.1.0-rc.3
```

Keep one `.oxlintrc.json` at the root so `extends` resolves relative to the root install. Apply package-specific rules with root-relative `overrides`:

```json
{
  "extends": ["./node_modules/@swarm-ax/swarmready/presets/base.json"],
  "ignorePatterns": ["**/node_modules/**"],
  "overrides": [
    {
      "files": ["packages/cli/**/*.ts"],
      "rules": { "eslint/no-console": "error" }
    }
  ]
}
```

Run the root binary from the workspace root. The ignore pattern excludes dependency directories at the root and inside packages.

```sh
./node_modules/.bin/oxlint --deny-warnings .
```

## Measure and migrate

1. Run the installed binary from the directory containing the config and record the diagnostic counts and elapsed time. Repeat with the current configuration for comparison. The report contains diagnostics even when lint exits with failures. Run the counting command separately after lint completes.

   ```sh
   time ./node_modules/.bin/oxlint --deny-warnings --format json . > oxlint-report.json
   ```

   ```sh
   node -e 'const counts = new Map(); for (const { code } of require("./oxlint-report.json").diagnostics) counts.set(code, (counts.get(code) ?? 0) + 1); for (const [code, count] of [...counts].sort((a, b) => b[1] - a[1])) console.log(count, code);'
   ```

2. Fix existing violations outright when practical. If the volume makes that impractical, roll out by package or rule. Use a baseline only when pre-existing debt would otherwise block adoption. Mirror the source path with one fragment per file, for example `.lint-baseline/src/parse.ts.json` containing `{"eslint/complexity": 2}` for two existing diagnostics in `src/parse.ts`. Have CI reject counts above the existing allowance, shrink allowances as violations are fixed, and take the lower value on merge conflict. Remove a fragment when the file passes or is deleted, and move it with a rename. For function-specific allowances, give each declaration a unique identity and use source positions to distinguish anonymous functions. The [baseline catalog entry](../rules/process/per-file-baseline-fragments.md) describes the policy. Implement enforcement in your consumer tooling.
3. Add your local `jsPlugins`, `rules`, and `overrides` alongside `extends` in the same config. Keep repo-specific rules local. Compare options and file scopes before removing a duplicate. Propose reusable rules using the issue outline below. A temporary local rule can cite the upstream issue until a release covers it.
4. [Migrate existing suppressions](#migrate-existing-suppressions) before turning on the CI gate.
5. Run lint in CI after installing the lockfile's dependencies. Use the same root binary and source scope as in the measurement:

   ```sh
   ./node_modules/.bin/oxlint --deny-warnings .
   ```

## Migrate existing suppressions

With the default preset, `// eslint-disable-next-line eqeqeq` stops suppressing `eslint/eqeqeq`. The directive also triggers `swarmready/require-suppression-reason` because it has no inline reason.

1. Before enabling the preset in CI, inventory the existing directives in tracked source files:

   ```sh
   git grep -n -E 'eslint-disable(-next-line|-line)?([[:space:]]|\*/|$)' -- '*.js' '*.jsx' '*.mjs' '*.cjs' '*.ts' '*.tsx' '*.mts' '*.cts'
   ```

2. Fix the underlying code and remove the directive where possible. For a necessary exception, narrow it to the rule and line and use `// oxlint-disable-next-line <plugin/rule> -- <reason>`. For example:

   ```ts
   // oxlint-disable-next-line eslint/eqeqeq -- The legacy input contract accepts both numeric and string IDs.
   ```

3. Run the preset and clean up unused directives before enabling the CI gate. Remove inline disables of protected policy rules and fix each underlying violation. See the catalog entries on [suppression reasons](../rules/swarmready/require-suppression-reason.md) and [policy protection](../rules/swarmready/no-policy-suppression.md).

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
      exclude:
        - "@swarm-ax/swarmready"
    groups:
      oxlint:
        patterns:
          - oxlint
          - "@oxlint/plugins"
          - "@swarm-ax/swarmready"
```

## Migrating from @osnoser1/swarmready

1. Replace the old dev dependency with `@swarm-ax/swarmready@0.2.0` and update your lockfile.
2. Update each Oxlint `extends` path to point to `node_modules/@swarm-ax/swarmready/presets/*.json`. The `swarmready/...` rule IDs stay the same.
3. Replace the old package name in pnpm's `minimumReleaseAgeExclude`, Bun's `minimumReleaseAgeExcludes`, or Dependabot's `cooldown.exclude` where configured. Update any Dependabot group patterns that name the package.

The old npm package will be deprecated with a message pointing to `@swarm-ax/swarmready`.

## Report a false positive or propose a rule

Open a [swarmready issue](https://github.com/swarm-ax/swarmready/issues/new) with the rule ID, preset, tool versions, minimal configuration and source file, exact command, and expected and actual diagnostics. For a new rule, describe the failure it prevents, its scope, the diagnostic and suggested repair, and measured violation count or runtime cost. Use the [catalog entry template](../rules/_template.md) to organize the evidence.
