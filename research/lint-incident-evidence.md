# Lint rule incidents: adoption-only verdicts

## Question and method

The phase-one catalog adopted 23 lint rules because a sibling repo enabled them and the agent-orchestration engine reported 0 violations. Zero violations measure migration cost, not a prevented failure. We searched for incidents those rules caught or would have caught.

The search covered three sibling repos with JavaScript or TypeScript sources. Sibling repo 1 and sibling repo 2 are private applications; sibling repo 3 is an Angular library linted with ESLint. A fourth sibling repo has no JavaScript or TypeScript files. For each rule we:

1. found the commit that enabled the rule and linted its parent commit;
2. classified every fix in that enabling change;
3. searched commit messages, issues, and PRs for bugs of the rule's shape;
4. scanned the diffs of all `fix` commits for the rule's exact repair, such as `x()` to `await x()` or `==` to `===`;
5. counted inline suppressions and `off` overrides of the rule over the full history.

Measurements used Oxlint 1.97.0 with type-aware linting through tsrs 7.1.0-rc.3 and the catalog's rule options. Counts at old commits used current dependencies, so type-aware counts there are approximate.

For [t3code](https://github.com/pingdotgg/t3code), we traced each of its four `off` settings to the change that introduced it. At the [pinned configuration](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/vite.config.ts#L474-L492), we enabled one rule at a time with t3code's own lint command (`effect-tsgo vp lint -f json`; vite-plus 1.9.0, Oxlint 1.96.0, `@effect/tsgo` 0.76.2) and classified a sample of reports. Its unchanged configuration reports 0 diagnostics over 8,818 files.

Raw outputs, scripts, and per-commit counts are kept in the maintainers' private evidence store because they name private repositories.

## Incidents

Only two rules have an incident: a real defect that the rule flagged at the exact lines.

| Rule                              | Incident                                                                                                                                                                                                                                                                                                                                                                        | Measured reports                                                                                                             |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `typescript/return-await`         | Sibling repo 1, PR #213: 14 unawaited returns inside `try`/`catch`. In 13 serverless entry points, typed authentication and not-found rejections skipped the `catch` that builds and logs the error response. In `deliverNotificationPush`, a rejected delivery-state update skipped the `catch` that records the delivery state. The code had shipped about six weeks earlier. | 21 at enable (14 in `try`, 7 style); 178 in sibling repo 2                                                                   |
| `typescript/no-floating-promises` | t3code at `247b72b`: [`shareGeneratedAttachment`](https://github.com/pingdotgg/t3code/blob/247b72b71b8c1545c5d224f163bdf1718d831904/apps/mobile/src/lib/attachmentDownload.ts#L342) starts an asynchronous file write without awaiting it and then shares the file. The sibling function in the same file awaits the same write.                                                | t3code 112 in 43 files; sampled 15: 1 bug, 8 false positives, 6 style; 30 at enable in sibling repo 2, all router navigation |

Neither defect has a recorded user-facing failure. They were latent when the rule found them.

## Rules without an incident

| Rule                                       | What enabling found                                                                                                                             | Reports where not enabled                                               |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `eslint/eqeqeq`                            | Sibling repo 1, PR #42: 1 numeric comparison, no behavior change                                                                                | 34 in sibling repo 2 (catalog options)                                  |
| `eslint/no-shadow`                         | Sibling repo 1, PR #75: 2 benign shadows                                                                                                        | 134 in sibling repo 2; 32 in sibling repo 3; t3code 2,111               |
| `eslint/require-unicode-regexp`            | Enabled only in new packages, with 0 at enable                                                                                                  | 2,472 in sibling repo 1; 384 in sibling repo 2; 120 in sibling repo 3   |
| `import/no-commonjs`                       | 0 at enable                                                                                                                                     | 7 in sibling repo 3                                                     |
| `import/no-cycle`                          | 0 at enable and 0 in every snapshot                                                                                                             | 0                                                                       |
| `import/no-duplicates`                     | 3 at enable in each of two siblings, mechanical merges                                                                                          | 2 in sibling repo 2                                                     |
| `import/no-mutable-exports`                | 0 in every snapshot                                                                                                                             | 0                                                                       |
| `typescript/await-thenable`                | Sibling repo 2, PR #474: 2 awaits of plain values in one test                                                                                   | t3code 34: 0 bugs, 10 false positives, 24 redundant awaits              |
| `typescript/consistent-type-exports`       | Sibling repo 1, PR #75: 1 export                                                                                                                | 38 in sibling repo 2                                                    |
| `typescript/no-deprecated`                 | Sibling repo 1, PR #82: 36 reports; the replacements broke compatibility with the deployed server version, so the same PR added 26 suppressions | 114 in sibling repo 2; 113 suppressions remain in sibling repo 1        |
| `typescript/no-import-type-side-effects`   | 0 at enable                                                                                                                                     | 39 in sibling repo 2; 8 in sibling repo 3                               |
| `typescript/no-misused-promises`           | Sibling repo 1, PR #213: 14 event handlers wrapped in `void`, rejection handling unchanged                                                      | 115 in sibling repo 2 with default options                              |
| `typescript/no-unnecessary-type-assertion` | Agent-orchestration engine: 1 redundant assertion                                                                                               | 211 in sibling repo 1 before PR #213; 189 in sibling repo 2; t3code 781 |
| `typescript/require-await`                 | Sibling repo 1: 29 functions, fixed by removing `async` or adding `await`                                                                       | 79 in sibling repo 2                                                    |
| `typescript/switch-exhaustiveness-check`   | Sibling repo 1, PR #213: 1 `default` replaced by explicit cases, behavior unchanged; 3 suppressions remain                                      | 21 in sibling repo 2                                                    |
| `unicorn/prefer-node-protocol`             | Sibling repo 1: 7 mechanical specifier rewrites                                                                                                 | 2 in sibling repo 3                                                     |
| `unicorn/prefer-string-replace-all`        | 0 at enable                                                                                                                                     | 16 in sibling repo 2; 13 in sibling repo 3                              |
| `eslint/no-warning-comments`               | Enabled only in the engine, with 0                                                                                                              | 1–2 per sibling                                                         |
| `typescript/ban-ts-comment`                | 3 directives at enable in each of two siblings                                                                                                  | 0 at current heads                                                      |
| `typescript/only-throw-error`              | Sibling repo 1, PR #213: 3 plain-object throws in tests; router `throw redirect()` false positives need an `off` override                       | 12 in sibling repo 2                                                    |
| `typescript/prefer-promise-reject-errors`  | Sibling repo 1, PR #9: 9 `reject(request.error)` calls inside each request's own `error` listener, where the value is a non-null `DOMException` | 28 in sibling repo 2                                                    |

Searches for bugs of each rule's shape (coercion, shadowed bindings, initialization-order failures, CommonJS loader errors, removed deprecated APIs, missing cases, non-`Error` throws or rejections) found none in commit messages, issues, or PRs. Sibling repo 1's later import-graph audit (PR #1714) counted 4 cyclic components (strongly connected groups of modules) in the value-import graph while `import/no-cycle` reported 0; it did not count individual cycles; the cause of the difference was not verified.

## t3code opt-outs

t3code gives no rule-specific reason for any of its four `off` settings.

| Rule                                       | Turned off by                                                                                                   | Reports at `247b72b` | Sample                                |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------- | -------------------: | ------------------------------------- |
| `typescript/await-thenable`                | [PR #2899](https://github.com/pingdotgg/t3code/pull/2899), with 14 other type-aware rules                       |       34 in 20 files | All 34: 0 bugs, 10 false positives    |
| `typescript/no-floating-promises`          | PR #2899                                                                                                        |      112 in 43 files | 15: 1 bug, 8 false positives, 6 style |
| `typescript/no-unnecessary-type-assertion` | PR #2899                                                                                                        |     781 in 338 files | 15: all redundant, 0 bugs             |
| `eslint/no-shadow`                         | Commit [`dfe0626`](https://github.com/pingdotgg/t3code/commit/dfe06261c459e9171d4fe4807bd1030fa3636b9f) (`fmt`) |   2,111 in 888 files | 15: 0 bugs, 3 false positives         |

PR #2899 gave one reason for the whole block: typed checks stay off until Oxlint's tsgolint path can integrate with `@effect/tsgo` diagnostics. [PR #53461](https://github.com/pingdotgg/t3code/pull/53461) later enabled type-aware linting, turned off two other rules with 223 warnings between them, and left these three off without comment. [PR #53486](https://github.com/pingdotgg/t3code/pull/53486) did not change these four settings.

The `await-thenable` false positives are 9 `Promise.all` calls and 1 `Promise.allSettled` call over mixed promises and plain values. Of the `no-floating-promises` reports, 39 are top-level `node:test` `test()` calls; the sampled false positives were such calls and `act()` timer wrappers. 223 of the `no-shadow` reports are the `it` parameter in `@effect/vitest`'s `it.layer(...)((it) => ...)` pattern.

## Decisions

AGENTS.md requires an `adopt` verdict to cite evidence and a measured cost. The two rules with incidents keep `adopt`. The 21 rules without one become `discourage` and leave the generated presets; their entries keep the previous setting for repositories whose own measurements justify it.

## Limits

The sample is three repositories and one public project. An absent incident is not proof that a rule never prevents one: a rule enabled from a repository's first commit leaves no fix to find. The two incidents are latent defects found at enable time, without a recorded failure. The t3code samples are small; the bug rate of 1 in 15 for `no-floating-promises` has a wide interval.
