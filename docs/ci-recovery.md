# CI failure classification and recovery

The classifier scans a sample of **all failed jobs from one attempt**, including failed matrix jobs. It assigns one class in this order: `infrastructure`, `environment`, `intermittent-test`, `functional-defect`. Unrecognized failures and incomplete samples fall back to `functional-defect`. Missing, empty, unreadable, and invalid UTF-8 logs make a sample incomplete.

## Validate a sample locally

Save each failed job's full log as a separate file. Use `--complete` only when you have every failed job's full log. Omit it when inspecting excerpts or when GitHub reports truncated logs.

```sh
pnpm exec swarmready-ci-classify --complete job-build.log job-tests.log > result.json
```

The CLI writes one JSON record to stdout and one human summary to stderr. The record includes `classification`, `complete`, the winning class's signature IDs, and sorted, unique `testIds`. Test IDs are present only when `intermittent-test` wins. The classification is available to JavaScript via `import { classifyFailure } from "@swarm-ax/swarmready/ci-recovery"`. Pass `{ complete, logs }` with one string per failed job and `null` for unavailable logs. The classifier operates on these inputs alone.

The built-in patterns cover explicit runner or package network failures, Docker registry failures, disk exhaustion, container memory exhaustion, and an explicit test-runner marker. Emit the marker only when the test runner has evidence for an individual test, such as a failed test passing on its own in-process retry while the job still fails:

```text
SWARMREADY_INTERMITTENT_TEST tests/cart.test.ts::loads-cart
```

Use a permanent ID independent of attempt, worker, and matrix configuration. It may contain up to 120 ASCII characters from letters, digits, periods, underscores, colons, slashes, and hyphens, starting with a letter or digit. An assertion failure or a passing workflow rerun alone supplies no test ID.

### Add consumer signatures

Keep a JSON signature file in the consumer repository and pass it with `--signatures ci-signatures.json`. The entries extend the built-ins. Each has a unique kebab-case `id`, a `classification` from the four classes above, and a JavaScript regular expression string `pattern`. Patterns use Unicode mode and match one line at a time after removing the GitHub Actions timestamp and `##[error]` prefix. An intermittent test pattern must extract the stable ID in a named group `testId`. Keep patterns narrow and test them with sanitized matching and non-matching samples.

```json
[
  {
    "id": "worker-image-boot",
    "classification": "environment",
    "pattern": "^Worker image boot interrupted$"
  }
]
```

JavaScript callers can pass the result of `parseSignatures(json)` as the optional second argument to `classifyFailure`. For the workflow, append the path to the trusted signature file to the `node .github/swarmready/ci-recovery/github.js` command.

## Enable recovery in GitHub Actions

Copy the template and runtime files from the same pinned installation. These commands assume a root installation of `@swarm-ax/swarmready`:

```sh
pkg=node_modules/@swarm-ax/swarmready
mkdir -p .github/workflows .github/swarmready/ci-recovery
cp "$pkg/templates/ci-recovery.yml" .github/workflows/ci-recovery.yml
cp "$pkg/dist/ci-recovery/classifier.js" "$pkg/dist/ci-recovery/github.js" .github/swarmready/ci-recovery/
printf '%s\n' '{"type":"module"}' > .github/swarmready/ci-recovery/package.json
```

1. In `ci-recovery.yml`, replace `workflows: [CI]` with the selected workflow names and set `SWARMREADY_CI_WORKFLOW_PATHS` to their exact, comma-separated paths, for example `.github/workflows/ci.yml,.github/workflows/windows.yml`. Leave the recovery workflow itself out of the list.
2. Commit the workflow, runtime files, and any consumer signature file to the default branch. Under **Settings → Secrets and variables → Actions → Variables**, set the repository variable `SWARMREADY_CI_RECOVERY` to `true`. It defaults to disabled. Remove the variable or set it to `false` to disable recovery.
3. The default retry classes are infrastructure, environment, and intermittent test. To limit them, set the job step's `SWARMREADY_CI_RETRY_CLASSES` environment variable in the workflow to a comma-separated subset, for example `infrastructure`.

The workflow reads the runtime files from the default-branch commit that triggered it. It reads plain-text job logs from the GitHub API without downloading candidate artifacts or using caches. A missing log, failed download, or sample over 16 MiB suppresses recovery. The adapter checks that the run is still a completed first failure before asking GitHub to rerun its failed jobs once. GitHub runs the retry with the original workflow's permissions and commit.

The adapter opens issues only for test evidence from a same-repository push to the default branch, after GitHub accepts the rerun. Pull request logs from branches in the same repository can qualify their run for a retry. Runs whose head repository is a fork are skipped before any log is read, because their logs are attacker-controlled and the recovery job holds write permissions. Reports include a stable ID and run number and deduplicate against all open issues carrying the same ID marker. Each run considers up to 10 test IDs. Recovery jobs eligible to report share a concurrency group so two jobs cannot create the same issue at once. GitHub keeps one pending job in that group and may replace it with a newer completion. A higher-priority classification suppresses all test reports for the sample.

Lint the installed workflow with `actionlint .github/workflows/ci-recovery.yml`. Before enabling it, use the local command on samples from the workflows you selected to verify the classes and test IDs.
