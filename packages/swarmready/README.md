# @swarm-ax/swarmready

Make your repo swarm-ready with Oxlint guardrails for suppression policy, module boundaries, and deterministic tests.

Use Node.js 22.17 or later and install the plugin with its TypeScript lint tooling:

```sh
npm install --save-dev --save-exact @swarm-ax/swarmready@0.8.0 oxlint@~1.97.0 @oxlint/plugins@~1.97.0 tsrs@7.1.0-rc.3
```

Add the preset to `.oxlintrc.json` alongside your project `tsconfig.json`:

```json
{
  "extends": ["./node_modules/@swarm-ax/swarmready/presets/base.json"],
  "ignorePatterns": ["**/node_modules/**"]
}
```

Use `node-cli.json` for Node.js libraries and CLIs. Extend `strict.json` after either preset to opt into strict rules; see the [adoption guide](https://github.com/swarm-ax/swarmready/blob/main/docs/adopt.md#opt-into-strict-rules). See the [preset options](https://github.com/swarm-ax/swarmready#oxlint-presets) and the included `catalog.md` for guardrails of all kinds, or browse [rules](https://github.com/swarm-ax/swarmready/tree/main/rules) on GitHub.

The package includes the `swarmready-ci-classify` CLI, a reusable classifier, and an opt-in GitHub Actions workflow. See the [CI recovery setup](https://github.com/swarm-ax/swarmready/blob/main/docs/ci-recovery.md).
