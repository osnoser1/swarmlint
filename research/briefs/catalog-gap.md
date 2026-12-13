# Compare findings with the catalog

Read `rules/**/*.md` at {{CATALOG_COMMIT}} and the notes and report in {{OUT_DIR}}. Run `research:gap` with inventory JSON and one or more measurement files. Review the enabled consumer rules absent from the catalog, adopted lint rules absent from consumer inventories, and planned rules still awaiting implementation.

Classify each distinct finding as:

- **covered** when a catalog entry addresses the failure at the measured scope.
- **partial** when a catalog entry addresses part of the failure or is still planned.
- **missing-in-scope** when a reusable, mechanically enforceable guardrail for parallel agent work can run in a consumer's CI, hooks, or tooling.
- **out-of-scope** when the finding is domain- or stack-specific to one repo, or belongs to runtime agent coordination.
- **contradicted** when evidence challenges the catalog's current verdict, setting, or cost.

Use the [README scope test](../../README.md#what-belongs-here), cite the relevant catalog file and pinned evidence, and include the expected cost or remaining measurement for each proposed change. Write `{{OUT_DIR}}/catalog-gap.md`. Put only anonymized catalog changes into a public PR.
