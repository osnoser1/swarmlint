---
bump: minor
section: Changed
---

- The base and node-cli presets no longer enable eight numerical size and structure rules or `swarmready/no-internal-barrels`: universal thresholds lack validation and internal barrels need project-specific public entrypoint exclusions. To retain a numerical rule, set `"<rule-id>": <the entry configuration value>` under `rules` in `.oxlintrc.json`, for example `"eslint/max-depth": ["error", {"max": 4}]`; see `rules/<rule-id>.md`. To retain `swarmready/no-internal-barrels`, configure its scoped override and exclude public entrypoints as described in `rules/swarmready/no-internal-barrels.md`.
