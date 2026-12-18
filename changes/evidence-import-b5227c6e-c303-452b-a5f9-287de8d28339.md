---
package: swarmready-tools
bump: minor
section: Added
---

- Import existing evidence with `repo.import` or `swarmready evidence import`. A dry run plans each entry by default; `--apply` writes runs that keep the source's `createdAt`, pass the same guard and limits as `put`, and are skipped on repeat by source digest. A durable import index outlives receipts and pruned runs: a pruned source plans as `skip-pruned` and is never imported again, and `repo.findImports` or `swarmready evidence list --source-digest` reports whether each source's run is present.
