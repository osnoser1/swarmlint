# Oxlint rule catalog

On {{DATE}}, research Oxlint {{OXLINT_VERSION}} for TypeScript codebases maintained by parallel coding agents. Start with the researcher instructions in the deep-research skill. Work read-only. Target TypeScript-only projects using Node with `erasableSyntaxOnly`, ESM, pnpm, and tsrs; prefer solutions that do not add ESLint. Use primary sources including the Oxlint and TypeScript documentation, release notes, and source repositories.

What changed since {{PREVIOUS_RUN_DATE}}? Compare the previous notes in {{PREVIOUS_OUT_DIR}} when available. Compare release notes, the versioned rule catalog and source, and the TypeScript and JS plugin integration. Flag what you could not verify for the pinned version.

For every candidate, record its exact rule ID, category, type-aware requirements, autofix, supported options and proposed settings, failure mode, and likely noise. Cover asynchronous errors, type escape hatches, size and complexity, dead code, import structure, and suppression governance. Check parity with ESLint, including option and diagnostic differences. Check the JS plugin API, disposal of unused suppressions, and machine-readable diagnostics with actionable messages.

Write `{{OUT_DIR}}/web-oxlint-catalog.md`. Record every search query and final non-redirect URL in `{{OUT_DIR}}/sources-web-oxlint-catalog.md`, with dates and versions where available.
