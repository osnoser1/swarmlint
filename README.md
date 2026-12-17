# swarmready

Make your repo swarm-ready: guardrails for codebases built by agent swarms.

When many coding agents edit one repository in parallel, the code fails in new ways:

- shared files become merge-conflict hotspots;
- exceptions pile up silently;
- functions grow until no agent can hold them in context;
- flaky tests burn CI time;
- error messages say what broke but not how to fix it.

swarmready collects guardrails for lint rules, repo checks, test determinism, CI and landing templates, and agent-facing repo files. Each entry must be enforceable by a tool and backed by evidence and measured cost.

If it runs in the consumer's CI, hooks, or tooling, it belongs here; runtime agent coordination stays in the [agent-orchestration skill](https://github.com/swarm-ax/agent-orchestration).

## Goals

- **Parallel work.** Support many agents editing at once without manual coordination, timing etiquette, or shared lists.
- **Low token cost.** Stay silent on success and emit one line per failure naming the admissible alternative or exact command.
- **Fast local checks.** Check only changed files when measurements show it helps.
- **Deterministic results.** Avoid flaky checks and unpinned network inputs.

## What belongs here

A guardrail belongs in swarmready when it helps agent swarms work in parallel in any repository: suppression governance, splitting measured hot edit points, per-file fragments instead of central lists, test timing and isolation, import and workspace boundaries, messages that name the next action, and CI or landing-queue templates.

A rule that only encodes one repository's domain or stack (its data layer, design system, or framework conventions) stays local to that repository.

When a consumer needs a guardrail that belongs here, it opens an issue in this repository first. It may ship a local version in the meantime if the local rule cites that issue, and it replaces the local rule when swarmready releases one.

## Status

Early. The lint catalog comes first. Repo checks, test determinism, CI and landing templates, and agent-facing repo files follow.

## Layout

- `rules/`: the catalog of lint rules and other consumer-repo checks, one file per guardrail. Each file states its kind and verdict:
  - `adopt`: use it;
  - `strict`: opt in while evidence for promotion is collected;
  - `discourage`: costs agent turns without catching bugs;
  - `avoid`: actively harmful in multi-agent work.

  See [`rules/_template.md`](rules/_template.md) for the format.

- [`packages/swarmready/`](packages/swarmready/): the `@swarm-ax/swarmready` Oxlint plugin.
  Every non-test `.ts` file in `src/rules/` must default-export a rule.
  Put tests beside their rules and helpers outside `src/rules/`.
  To protect a rule by default, add its repair text in `src/policy/<plugin>/<rule-name>.txt`.
- [Adoption guide](docs/adopt.md): install a preset, measure violations, and migrate an existing project.
- Guardrail catalog: browse all lint, check, template, and CI entries in `node_modules/@swarm-ax/swarmready/catalog.md` after installation, or browse [`rules/`](https://github.com/swarm-ax/swarmready/tree/main/rules) on GitHub.
- [Research](research/README.md) covers recurring evidence collection, candidate measurement, and catalog gaps.

## Oxlint presets

Install `@swarm-ax/swarmready`, `oxlint@~1.97.0`, `@oxlint/plugins@~1.97.0`, and `tsrs@7.1.0-rc.3` as dev dependencies. Use Node.js 22.17 or later and a project `tsconfig.json`. Extend the installed preset in `.oxlintrc.json`:

```json
{
  "extends": ["./node_modules/@swarm-ax/swarmready/presets/base.json"],
  "ignorePatterns": ["**/node_modules/**"]
}
```

Use `node-cli.json` for Node.js CLIs and libraries. Extend `strict.json` after either preset to opt into strict rules; see the [adoption guide](docs/adopt.md#opt-into-strict-rules). Both presets load the Swarmready plugin and set three global Oxlint options. Override any of them under `options` in your own `.oxlintrc.json`:

| Preset option                            | Behavior                                                                               | Opt out                                                                                                    |
| ---------------------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `typeAware: true`                        | Runs rules that use TypeScript types. Install `tsrs` to provide the type-aware runner. | Set `options.typeAware` to `false`.                                                                        |
| `respectEslintDisableDirectives: false`  | Existing `eslint-disable` comments stop suppressing Oxlint diagnostics.                | Set `options.respectEslintDisableDirectives` to `true`. Swarmready's suppression policy rules still apply. |
| `reportUnusedDisableDirectives: "error"` | Reports unused disable directives as errors.                                           | Set `options.reportUnusedDisableDirectives` to `"off"`.                                                    |

For release instructions, see [RELEASING.md](RELEASING.md).

## Checks

Use Node and pnpm at the versions pinned in `package.json`, then run `pnpm install --frozen-lockfile`.

- `pnpm format:check` checks formatting. Run `pnpm format` to apply it.
- `pnpm lint` runs type-aware lint, reports TypeScript compiler diagnostics, and checks the JavaScript allowlist.
- `pnpm test` runs the Node tests with an isolation preload. It sets `AGENT_EVIDENCE_ROOT_WITHIN` to a private temporary directory for the test process and every process that inherits its environment. Pass a fixture boundary explicitly when spawning with a fresh environment.
- `pnpm check` validates the rule schema, checks generated presets, and scans tracked files for private data. Run `pnpm presets:generate` after editing preset configuration. Set `SWARMREADY_PRIVATE_TERMS_FILE` to a newline-separated terms file to enable the private-term scan. CI reads its `SWARMREADY_PRIVATE_TERMS` secret. It scans tracked paths as well as file contents; diagnostics redact matching path segments. Same-repository pull requests fail if the secret is missing. Fork pull requests do not receive repository secrets, so a maintainer must run `pnpm check` and `node tools/check.ts --pr-body <file>` with the private terms configured before merging.
- `pnpm test:pack` packs and installs the npm tarball in a temporary consumer and tests both presets.
- `node tools/check.ts --pr-body <file>` also scans a pull request draft.

## License

MIT

The runtime check uses `.nvmrc` as its source of truth and verifies `devEngines`, `engines`, workspace runtime approval, and the active Node version. The `engines` range describes support without forcing a separate failure before pnpm can download the pinned runtime; direct checks reject a different active version. On one local run, direct Node startup took 0.03 s and `pnpm exec node` took 1.21 s while selecting the pinned version.
