---
bump: minor
section: Changed
---

The base and node-cli presets no longer enable eight numerical size and structure rules or `swarmready/no-internal-barrels`: evidence does not validate universal thresholds, and internal barrels need project-specific public entrypoint exclusions. To keep a rule, copy the configuration block from its catalog entry into the consumer's `.oxlintrc.json`.
