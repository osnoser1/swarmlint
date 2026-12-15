import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { recover } from "./github.ts";

const run = {
  id: 42,
  workflow_id: 7,
  run_number: 12,
  created_at: "2026-01-01T00:00:00Z",
  run_attempt: 1,
  status: "completed",
  conclusion: "failure",
  path: ".github/workflows/ci.yml",
  event: "push",
  head_branch: "main",
  head_sha: "a".repeat(40),
  head_repository: { full_name: "example/sample" },
  pull_requests: [{ number: 5 }],
};

const options = {
  runId: run.id,
  repository: "example/sample",
  defaultBranch: "main",
  workflowPaths: [run.path],
};

function log(name: string): Buffer {
  return readFileSync(new URL(`../test/fixtures/ci-recovery/${name}.log`, import.meta.url));
}

interface Scenario {
  readonly run?: Partial<typeof run>;
  readonly current?: Partial<typeof run>;
  readonly count?: number;
  readonly headSha?: string;
  readonly newerRun?: boolean;
  readonly issues?: readonly object[];
  readonly retryClasses?: (typeof options & Parameters<typeof recover>[0])["retryClasses"];
}

async function simulate(logs: readonly (Buffer | null)[], scenario: Scenario = {}) {
  const writes: { path: string; data: object }[] = [];
  const reads: string[] = [];
  const downloaded: number[] = [];
  const summaries: string[] = [];
  const source = "/actions/runs/42";
  let checked = false;
  await recover(
    { ...options, ...(scenario.retryClasses && { retryClasses: scenario.retryClasses }) },
    (path, data) => {
      if (data !== undefined) {
        writes.push({ path, data });
        return Promise.resolve(new Response(null, { status: 201 }));
      }
      reads.push(path);
      if (path === source) {
        const current = checked ? scenario.current : undefined;
        checked = true;
        return Promise.resolve(Response.json({ ...run, ...scenario.run, ...current }));
      }
      if (path === `${source}/attempts/1/jobs?per_page=100&page=1`) {
        return Promise.resolve(
          Response.json({
            total_count: scenario.count ?? logs.length,
            jobs: logs.map((_, id) => ({ id: id + 1, status: "completed", conclusion: "failure" })),
          }),
        );
      }
      const sha = scenario.headSha ?? run.head_sha;
      if (path === "/branches/main") {
        return Promise.resolve(Response.json({ commit: { sha } }));
      }
      if (path === "/pulls/5") {
        return Promise.resolve(
          Response.json({
            state: "open",
            head: { sha, ref: "main", repo: run.head_repository },
          }),
        );
      }
      if (path.startsWith("/actions/workflows/7/runs?")) {
        const query = new URLSearchParams(path.split("?")[1]);
        assert.equal(query.get("branch"), "main");
        assert.equal(query.get("created"), `>=${run.created_at}`);
        const runs =
          scenario.newerRun === true
            ? [{ ...run, id: 43, run_number: 13, status: "queued", conclusion: null }, run]
            : [run];
        return Promise.resolve(Response.json({ total_count: runs.length, workflow_runs: runs }));
      }
      assert.match(path, /^\/issues\?state=open&per_page=100&page=\d+$/u);
      return Promise.resolve(Response.json(path.endsWith("page=1") ? (scenario.issues ?? []) : []));
    },
    (id) => {
      downloaded.push(id);
      return Promise.resolve(logs[id - 1] ?? null);
    },
    (line) => summaries.push(line),
  );
  return { writes, reads, downloaded, summaries };
}

await test("mixed infrastructure and test failures retry once without issue reporting", async () => {
  const { writes, reads, downloaded, summaries } = await simulate([
    log("intermittent-test"),
    log("infrastructure"),
  ]);
  assert.deepEqual(downloaded, [1, 2]);
  assert.match(summaries[0] ?? "", /infrastructure/u);
  assert.deepEqual(writes, [{ path: "/actions/runs/42/rerun-failed-jobs", data: {} }]);
  assert.ok(reads.every((path) => !path.startsWith("/issues")));
});

await test("skips a pull request run whose head moved", async () => {
  const headSha = "b".repeat(40);
  const { writes, summaries } = await simulate([log("infrastructure")], {
    run: { event: "pull_request" },
    headSha,
  });
  assert.deepEqual(writes, []);
  assert.equal(summaries.length, 1);
  assert.match(summaries[0] ?? "", new RegExp(`PR #5.*${headSha}`, "u"));
});

await test("skips a newer workflow run on the same branch even at the same head", async () => {
  const { writes, summaries } = await simulate([log("infrastructure")], { newerRun: true });
  assert.deepEqual(writes, []);
  assert.equal(summaries.length, 1);
  assert.match(summaries[0] ?? "", /newer.*run 43/u);
});

await test("skips a push run whose branch moved", async () => {
  const headSha = "b".repeat(40);
  const { writes, summaries } = await simulate([log("infrastructure")], { headSha });
  assert.deepEqual(writes, []);
  assert.equal(summaries.length, 1);
  assert.match(summaries[0] ?? "", new RegExp(`branch.*${headSha}`, "u"));
});

await test("retries a run only after checking its current head and workflow runs", async () => {
  const { reads, writes } = await simulate([log("infrastructure")]);
  assert.deepEqual(reads.slice(0, 4), [
    "/actions/runs/42",
    "/actions/runs/42/attempts/1/jobs?per_page=100&page=1",
    "/actions/runs/42",
    "/branches/main",
  ]);
  assert.match(reads[4] ?? "", /^\/actions\/workflows\/7\/runs\?/u);
  assert.deepEqual(writes, [{ path: "/actions/runs/42/rerun-failed-jobs", data: {} }]);
});

await test("only complete samples from selected first failures may retry", async () => {
  const infra = log("infrastructure");
  const cases: readonly [readonly (Buffer | null)[], Scenario][] = [
    [[infra, null], {}],
    [[infra], { count: 2 }],
    [[infra], { run: { path: ".github/workflows/other.yml" } }],
    [[infra], { run: { run_attempt: 2 } }],
    [[infra], { run: { head_repository: { full_name: "fork/sample" } } }],
    [[infra], { current: { head_repository: { full_name: "fork/sample" } } }],
    [[infra], { current: { run_attempt: 2 } }],
    [[infra], { run: { event: "pull_request", pull_requests: [] } }],
    [[infra, log("functional-defect")], {}],
    [[log("functional-defect")], {}],
    [[log("environment")], { retryClasses: ["infrastructure"] }],
  ];
  for (const [logs, scenario] of cases) {
    assert.deepEqual((await simulate(logs, scenario)).writes, []);
  }
});

await test("reports accepted test IDs from a default-branch push and deduplicates across open issues", async () => {
  const testId = "checkout.test.ts::loads-cart";
  const hash = createHash("sha256").update(testId).digest("hex");
  const issue = { body: `<!-- swarmready-ci-test:${hash} -->` };
  const flaky = log("intermittent-test");
  const { writes } = await simulate([flaky, flaky]);
  assert.deepEqual(
    writes.map(({ path }) => path),
    ["/actions/runs/42/rerun-failed-jobs", "/issues"],
  );
  assert.match(JSON.stringify(writes[1]?.data), new RegExp(hash, "u"));
  assert.match(JSON.stringify(writes[1]?.data), /Flaky test: checkout\.test\.ts::loads-cart/u);
  const existing = await simulate([flaky], { issues: [issue] });
  assert.deepEqual(
    existing.writes.map(({ path }) => path),
    ["/actions/runs/42/rerun-failed-jobs"],
  );

  const pr = await simulate([flaky], { run: { event: "pull_request" } });
  assert.equal(pr.writes.length, 1);
  assert.ok(pr.reads.every((path) => !path.startsWith("/issues")));
});
