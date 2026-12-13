# swarmlint

Lint rules and guardrails for codebases built by agent swarms.

When many coding agents edit one repository in parallel, the code fails in new ways:
- shared files become merge-conflict hotspots;
- exceptions pile up silently;
- functions grow until no agent can hold them in context;
- flaky tests burn CI time;
- error messages say what broke but not how to fix it.

swarmlint collects the rules that prevent these failures. Each rule comes with the agent failure it prevents, the evidence behind it, its measured cost, and a ready-to-use implementation.

## Status

Early. The rule catalog comes first. Shareable oxlint presets and plugins follow.

## Layout

- `rules/`: the catalog, one file per rule. Each file states the rule's verdict:
  - `adopt`: use it;
  - `discourage`: costs agent turns without catching bugs;
  - `avoid`: actively harmful in multi-agent work.

  See [`rules/_template.md`](rules/_template.md) for the format.

## Checks

Run `npm run check` or `node tools/check.mjs` to validate rule files and scan tracked files for private data. Set `SWARMLINT_PRIVATE_TERMS_FILE` to a newline-separated terms file to enable the private-term scan; CI reads its `SWARMLINT_PRIVATE_TERMS` secret.
- `packages/` (planned): an oxlint preset (`extends`) and a plugin with custom rules.
- `docs/adopt.md` (planned): how a new or existing project adopts swarmlint and records its deviations.

## License

MIT
