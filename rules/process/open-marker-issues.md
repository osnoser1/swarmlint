---
id: process/open-marker-issues
kind: check
verdict: adopt
applies-to: [typescript, javascript, github-actions]
blocking: true
---

## Agent failure it prevents

A test exception can outlive its tracking issue, leaving a skipped test or timing hazard without an active path to repair.

## Configuration

Run `node tools/lint-checks/marker-issues.ts` via `pnpm lint` in CI with `CI=true`, `GITHUB_REPOSITORY=owner/repository`, `GITHUB_TOKEN` with issues read access, and `gh` installed. It scans tracked `*.test.*` and `*.spec.*` JavaScript and TypeScript files for standalone line comments in the formats accepted by the timing and quarantine rules, deduplicates issue numbers, and queries the current repository in one GraphQL request. In local runs (`CI` is not `true`) it silently succeeds without a token or network access. CI fails if credentials, the repository, or the query cannot be verified.

## Message contract

For every marker whose issue is closed or missing, report the file and line and tell the author to open or reopen the issue, or remove the exception and restore the test. A query failure produces one line telling the author to check the token, repository, `gh`, and connectivity, and rerun `pnpm lint`.

## Evidence

The [test determinism follow-up #20](https://github.com/swarm-ax/swarmready/issues/20) identified that marker syntax alone accepts missing and closed tracking issues. PR #210 implemented syntax validation and recorded the tracker-aware check as the remaining gap.

## Cost

On Linux x64 and Node 26, a live single-issue GitHub query took 0.46 s, both for an open issue and a missing issue; local execution makes no network request. A missing marker produced one diagnostic line. Concurrent changes need no shared exception list. Network or GitHub failures block CI and require a rerun.

## Exceptions

This check only accepts issues in the repository running CI. It checks standalone line comments in test filenames matching `*.test.*` or `*.spec.*`; syntax, placement, and test behavior remain the lint rules' responsibility. It does not check external trackers or arbitrary custom test file names.

## Bypass

Removing the checker, its CI token, the test, or the guarded code is not detected by this check. Review changes to CI and tests, retain the lint policy and executable tests, and verify test coverage and behavior when removing an exception.
