# Audit one target repository

On {{DATE}}, audit the TypeScript guardrails in {{TARGET_REPO}} at {{TARGET_COMMIT}}. Work read-only: no commits, pushes, or comments. Start with the researcher instructions in the deep-research skill. Read the pinned commit with `git show` and `git ls-tree`. Use `research:measure` for runs in a disposable worktree.

Inventory the lint, formatter, TypeScript, tests, custom checks, scripts, and CI settings that govern the target. Include plugins, type-aware mode, overrides, suppressions, baselines, blocking behavior, and examples of diagnostic next actions. Cite repo-relative paths at the commit and use issue or PR evidence for rollout intent.

Build a candidate list for safety, function metrics, imports and architecture, and agent-facing messages. Measure candidates individually over the existing JSON, JSONC, JavaScript, or TypeScript config. Record tool versions, options, violation counts, files, timing availability, and errors. Keep successful measurements alongside candidate and flag failures in a partial report. Use `--per-function` to capture the metric distribution Oxlint emits and `--tsconfig-flags` to probe strict compiler options individually and record their deltas from the baseline. When measuring only compiler options, pass an existing `--config` path in the analysis directory. The command leaves that file unread. Distinguish rules already enabled from candidates enabled only for measurement.

Write `{{OUT_DIR}}/repo-audit.md` and keep the commands, candidates, and measurement JSON alongside it.
