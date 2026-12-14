# TypeScript boundary and guardrail tools

On {{DATE}}, compare tooling that can enforce module boundaries, cycle limits, dead-code removal, public API contracts, test determinism, merge-conflict reduction, and suppression governance. Start with the researcher instructions in the deep-research skill. Work read-only. Target TypeScript-only projects using Node with `erasableSyntaxOnly`, ESM, pnpm, and tsrs; prefer solutions that do not add ESLint. Use primary sources including the Oxlint and TypeScript documentation, release notes, and source repositories.

What changed since {{PREVIOUS_RUN_DATE}}? Compare the previous notes in {{PREVIOUS_OUT_DIR}} when available. Check current releases and primary documentation for tools such as dependency-cruiser, Knip, API Extractor, ESLint boundary plugins, and Oxlint {{OXLINT_VERSION}}. Compare what they enforce, compatibility with pnpm workspaces and native Node TypeScript, type-checker or bundler requirements, speed evidence, maintenance status, and machine-readable output. Include a minimal config sketch and call out features with no verified implementation.

Write `{{OUT_DIR}}/web-boundary-tools.md`. Record every search query and final non-redirect URL in `{{OUT_DIR}}/sources-web-boundary-tools.md`, with dates and versions where available.
