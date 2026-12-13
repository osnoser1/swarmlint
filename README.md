# swarmready

Make your repo swarm-ready: guardrails for codebases built by agent swarms.

When many coding agents edit one repository in parallel, the code fails in new ways:

- shared files become merge-conflict hotspots;
- exceptions pile up silently;
- functions grow until no agent can hold them in context;
- flaky tests burn CI time;
- error messages say what broke but not how to fix it.

swarmready collects guardrails for lint rules, repo checks, test determinism, CI and landing templates, and agent-facing repo files. Each entry must be enforceable by a tool and backed by evidence and measured cost.

If it runs in the consumer's CI, hooks, or tooling, it belongs here; runtime agent coordination stays in the [agent-orchestration skill](https://github.com/osnoser1/agent-orchestration).

## What belongs here

A guardrail belongs in swarmready when it helps agent swarms work in parallel in any repository: suppression governance, size limits, per-file fragments instead of central lists, test timing and isolation, import and workspace boundaries, messages that name the next action, and CI or landing-queue templates.

A rule that only encodes one repository's domain or stack (its data layer, design system, or framework conventions) stays local to that repository.

When a consumer needs a guardrail that belongs here, it opens an issue in this repository first. It may ship a local version in the meantime if the local rule cites that issue, and it replaces the local rule when swarmready releases one.

## Status

Early. The lint catalog comes first. Repo checks, test determinism, CI and landing templates, and agent-facing repo files follow.

## Layout

- `rules/`: the catalog of lint rules and other consumer-repo checks, one file per guardrail. Each file states its kind and verdict:
  - `adopt`: use it;
  - `discourage`: costs agent turns without catching bugs;
  - `avoid`: actively harmful in multi-agent work.

  See [`rules/_template.md`](rules/_template.md) for the format.

- [`packages/swarmready/`](packages/swarmready/): the `@osnoser1/swarmready` Oxlint plugin.
  Every non-test `.ts` file in `src/rules/` must default-export a rule.
  Put tests beside their rules and helpers outside `src/rules/`.
  To protect a rule by default, add its repair text in `src/policy/<plugin>/<rule-name>.txt`.
- `docs/adopt.md` (planned): how a new or existing project adopts swarmready and records its deviations.
- [Research](research/README.md) covers recurring evidence collection, candidate measurement, and catalog gaps.

## Checks

Use Node and pnpm at the versions pinned in `package.json`, then run `pnpm install --frozen-lockfile`.

- `pnpm format:check` checks formatting. Run `pnpm format` to apply it.
- `pnpm lint` runs type-aware lint and checks the JavaScript allowlist.
- `pnpm typecheck` checks TypeScript. `pnpm test` runs the Node tests.
- `pnpm check` validates the rule schema and scans tracked files for private data. Set `SWARMREADY_PRIVATE_TERMS_FILE` to a newline-separated terms file to enable the private-term scan. CI reads its `SWARMREADY_PRIVATE_TERMS` secret.
- `node tools/check.ts --pr-body <file>` also scans a pull request draft.

## License

MIT
