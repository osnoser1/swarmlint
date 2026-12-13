# Changelog

## 0.1.1

### Fixed

- Report bare ESLint disable directives through both suppression rules in the default presets without aborting the JS plugin (#25).

### Changed

- Explain why consumers need an explicit dependency exclusion and include compact block directives in the migration inventory (#26).

- Document package-specific release-age exemptions for pnpm and Bun, grouped updates for exact pins, and guardrail costs for concurrent agents.

## 0.1.0

- Add the evidence-backed guardrail catalog covering lint, repository checks, and agent workflows.
- Ship the Swarmready Oxlint plugin with 14 rules for suppression governance, module boundaries, runtime coordination, and deterministic tests.
- Ship catalog-generated `base` and `node-cli` presets for TypeScript projects and Node.js CLIs and libraries.
