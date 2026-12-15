# Changelog

## 0.6.0

### Added

- Add evidence-based documentation and skill guidance.

### Fixed

- Exempt exact package export targets from the internal-barrel rule automatically.
- Lead changelog sections with breaking changes and point rule references to the published catalog.
- Align the local pre-commit checks with CI and clarify line counting and Dependabot cooldown guidance.

## 0.5.0

### Changed

- The base and node-cli presets no longer enable eight numerical size and structure rules or `swarmready/no-internal-barrels`: universal thresholds lack validation and internal barrels need project-specific public entrypoint exclusions. To retain a numerical rule, set `"<rule-id>": <the entry configuration value>` under `rules` in `.oxlintrc.json`, for example `"eslint/max-depth": ["error", {"max": 4}]`; see `catalog.md`. To retain `swarmready/no-internal-barrels`, configure its scoped override and exclude public entrypoints as described in `catalog.md`.

## 0.4.0

### Added

- Generate a browsable catalog of all guardrail entries.
- Add a consumer AGENTS.md template with task and skill pointers.
- Add a local Git history check for frequently edited shared files.

### Changed

- Add verified evidence to catalog entries
- Reduce descriptor-lock-identity lint time by resolving scopes only in files with a potential fs acquisition source.
- Count code lines in the file size preset and clarify scoped rule evidence.
- Run compiler diagnostics in lint instead of a duplicate typecheck gate.
- Existing TypeScript compiler errors (for example TS2307, TS6133, or TS2322) now fail lint: fix them or set `options.typeCheck: false`; if disabling `typeAware`, set both options to `false`. After comparing coverage, remove a duplicate tsc/tsrs step; lint does not check ignored files.

### Fixed

- Correct two evidence citations in swarmready/no-unit-child-processes.
- Document the callback-reassigned variable false positive in typescript/no-unnecessary-condition and the AbortController alternative.
- Detect escaped CommonJS lock acquisition names in descriptor-lock-identity.

## 0.3.2

### Changed

- Document check command exit codes, empty PR body handling, and silent success.
- Show a bounded list of failing test names before the gate output tail.

### Fixed

- Report concatenated and type-converted patterns in no-raw-regex, and child processes started in import("node:child_process").then callbacks in no-unit-child-processes.
- Pin the documented package installation version.
- Catch additional process-group, lock-identity, parity, barrel, and test-determinism lint violations.
- Clarify suppression directive locations in component script blocks.

## 0.3.1

### Fixed

- Recognize device mismatch exit guards in inode identity checks.
- Normalize workspace patterns before matching package boundaries.
- Preserve workspace patterns containing hashes and apply later exclusions.
- Bound glob scans and ignore installed dependencies when checking package boundaries.
- Warn once when a package or workspace manifest cannot be read.
- Skip comment-only pnpm workspace sequence items.
- Allow scoped child process signals with optional kill flags.
- Allow scoped child and process-group signals and bounded GitHub reads.
- Suggest a bounded GitHub run watch in polling diagnostics.
- Block discovery-to-signal loops and additional command wrappers in the agent guard.
- Include the blocked command segment in agent guard diagnostics.

## 0.3.0

### Added

- Add the swarmready-agent-guard CLI, a pre-tool Bash hook that blocks kills by process name and unbounded GitHub polling loops (#80).
- Add opt-in rules no-relative-package-imports, no-inode-only-identity and no-signal-zero-liveness (#82).

### Fixed

- Skip unreadable and non-regular package manifests in no-relative-package-imports.

## 0.2.1

### Changed

- Publish from the release workflow with npm provenance. 0.2.0 was published manually without a provenance attestation; the package contents are unchanged.

## 0.2.0

### Changed

- Rename the npm package from `@osnoser1/swarmready` to `@swarm-ax/swarmready`.
- **BREAKING:** Replace the dev dependency, update Oxlint `extends` paths to use `node_modules/@swarm-ax/swarmready/presets/`, and update any package-specific release-age exclusions. The `swarmready/...` rule IDs stay the same.

## 0.1.1

### Fixed

- Report disallowed inline disable directives at the end of the file in both ESLint directive modes, with the line and column of the directive in each message. With Oxlint 1.97, overlapping disables leave these guard diagnostics visible (#25).

### Changed

- Explain why consumers need an explicit dependency exclusion and include compact block directives in the migration inventory (#26).

- Document package-specific release-age exemptions for pnpm and Bun, grouped updates for exact pins, and guardrail costs for concurrent agents.

## 0.1.0

- Add the evidence-backed guardrail catalog covering lint, repository checks, and agent workflows.
- Ship the Swarmready Oxlint plugin with 14 rules for suppression governance, module boundaries, runtime coordination, and deterministic tests.
- Ship catalog-generated `base` and `node-cli` presets for TypeScript projects and Node.js CLIs and libraries.
