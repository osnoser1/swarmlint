import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";

import { runCommand } from "./git.ts";

interface Job {
  needs?: string | string[];
  if?: string;
  uses?: string;
  with?: Record<string, string>;
  permissions?: Record<string, string>;
  strategy?: { matrix: { os: string; node: string[] } };
  steps: {
    run?: string;
    id?: string;
    if?: string;
    env?: Record<string, string>;
    "continue-on-error"?: unknown;
  }[];
}

function readWorkflow(name: string) {
  return parse(
    readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), "utf8"),
  ) as {
    on: Record<string, unknown>;
    env: Record<string, string>;
    permissions: Record<string, string>;
    jobs: Partial<Record<string, Job>>;
  };
}

const workflow = readWorkflow("tools-release");
const buildWorkflow = readWorkflow("tools-build");
const matrixWorkflow = readWorkflow("tools-matrix");

await test("tag pushes and dispatch dry-runs have a successful changes ancestor before the full matrix", (t) => {
  assert.deepEqual(workflow.on.push, { tags: ["tools-v*"] });
  assert.deepEqual(workflow.on.workflow_dispatch, {
    inputs: { mode: { type: "choice", required: true, options: ["dry-run", "reserved"] } },
  });
  const { changes, build, matrix, release } = workflow.jobs;
  assert.ok(
    changes !== undefined && build !== undefined && matrix !== undefined && release !== undefined,
  );
  assert.equal(changes.if, undefined);
  assert.equal(changes.steps[0]?.if, "env.TOOLS_VALIDATION == 'true'");
  const paths = changes.steps[1];
  assert.ok(paths?.run !== undefined);
  const dir = mkdtempSync(join(tmpdir(), "tools-release-paths-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const output = join(dir, "output");
  const result = runCommand(
    "env",
    [
      "TOOLS_VALIDATION=false",
      "BASE_SHA=",
      `GITHUB_OUTPUT=${output}`,
      "bash",
      "-e",
      "-c",
      paths.run,
    ],
    dir,
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(readFileSync(output, "utf8"), "tools=true\n");

  assert.equal(build.needs, "changes");
  assert.equal(build.uses, "./.github/workflows/tools-build.yml");
  assert.equal(
    build.if?.trim().replaceAll(/\s+/gu, " "),
    "!cancelled() && inputs.mode != 'reserved' && needs.changes.result == 'success' && needs.changes.outputs.tools == 'true'",
  );
  assert.equal(matrix.needs, "build");
  assert.equal(matrix.if, undefined);
  assert.equal(matrix.uses, "./.github/workflows/tools-matrix.yml");
  assert.equal(release.needs, "matrix");
  assert.equal(release.if, "github.event_name == 'push'");
  assert.equal(buildWorkflow.env.SHARED_SHA, workflow.env.SHARED_SHA);
  for (const job of [buildWorkflow.jobs.build, matrixWorkflow.jobs.smoke]) {
    assert.ok(job !== undefined);
    const retried = job.steps.filter((step) => step["continue-on-error"] !== undefined);
    assert.ok(retried.length > 0);
    for (const step of retried) {
      assert.equal(step["continue-on-error"], "${{ env.TOOLS_VALIDATION == 'true' }}", step.id);
    }
  }
});

await test("tools-gate reports on PRs and merge groups after build and matrix", () => {
  assert.equal(workflow.on.pull_request, null);
  assert.equal(workflow.on.merge_group, null);
  const gate = workflow.jobs["tools-gate"];
  assert.ok(gate !== undefined);
  assert.deepEqual(gate.needs, ["changes", "build", "matrix"]);
  assert.match(gate.if ?? "", /^always\(\)/u);
  assert.equal(
    workflow.jobs.matrix?.with?.["linux-only"],
    "${{ github.event_name == 'merge_group' }}",
  );
  assert.equal(
    gate.steps[3]?.if,
    "github.event_name == 'pull_request' && needs.changes.outputs.tools == 'true'",
  );
});

const gateRows = [
  ["docs only", "success", "false", "skipped", "skipped", 0],
  ["merge-group Linux legs all pass", "success", "true", "success", "success", 0],
  ["one matrix leg fails", "success", "true", "success", "failure", 1],
  ["build skipped", "success", "true", "skipped", "skipped", 1],
  ["build cancelled", "success", "true", "cancelled", "skipped", 1],
  ["build skipped despite matrix success", "success", "true", "skipped", "success", 1],
  ["build cancelled despite matrix success", "success", "true", "cancelled", "success", 1],
  ["build failed", "success", "true", "failure", "skipped", 1],
  ["matrix cancelled", "success", "true", "success", "cancelled", 1],
  ["path detection failed", "failure", "", "skipped", "skipped", 1],
  ["missing path result", "success", "", "skipped", "skipped", 1],
] as const;

for (const [
  name,
  DETECTION_RESULT,
  TOOLS_CHANGED,
  BUILD_RESULT,
  MATRIX_RESULT,
  expected,
] of gateRows) {
  await test(`tools-gate: ${name}`, () => {
    const step = workflow.jobs["tools-gate"]?.steps[0];
    assert.ok(step?.run !== undefined);
    assert.deepEqual(step.env, {
      TOOLS_CHANGED: "${{ needs.changes.outputs.tools }}",
      DETECTION_RESULT: "${{ needs.changes.result }}",
      BUILD_RESULT: "${{ needs.build.result }}",
      MATRIX_RESULT: "${{ needs.matrix.result }}",
    });
    const result = runCommand(
      "env",
      [
        `DETECTION_RESULT=${DETECTION_RESULT}`,
        `TOOLS_CHANGED=${TOOLS_CHANGED}`,
        `BUILD_RESULT=${BUILD_RESULT}`,
        `MATRIX_RESULT=${MATRIX_RESULT}`,
        "GITHUB_RUN_ID=321",
        "bash",
        "-e",
        "-c",
        step.run,
      ],
      process.cwd(),
    );
    assert.equal(result.status, expected, result.stdout + result.stderr);
    if (expected === 1) assert.match(result.stdout, /::error::.*gh run rerun 321 --failed/u);
  });
}

await test("tools path detection compares the event base to HEAD, including renamed tools files", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tools-gate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  function git(...args: string[]) {
    const result = runCommand("git", args, dir);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return result.stdout.trim();
  }
  function commit(message: string) {
    git("add", ".");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=noreply@example.invalid",
      "commit",
      "-qm",
      message,
    );
    return git("rev-parse", "HEAD");
  }
  const step = workflow.jobs.changes?.steps[1];
  assert.ok(step?.run !== undefined);
  const script = step.run;
  const paths = /HEAD -- \\\n([\s\S]+?) \|\| status=/u.exec(script)?.[1];
  assert.deepEqual(paths?.replaceAll("\\\n", "").trim().split(/\s+/u), [
    ".nvmrc",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "package.json",
    "packages/swarmready-tools/",
    ".github/workflows/tools-release.yml",
    ".github/workflows/tools-build.yml",
    ".github/workflows/tools-matrix.yml",
    ".github/workflows/tools-main.yml",
    "tools/tools-matrix.ts",
  ]);
  assert.equal(
    step.env?.BASE_SHA,
    "${{ github.event.pull_request.base.sha || github.event.merge_group.base_sha }}",
  );
  const output = join(dir, "output");
  function detect(base: string, expected: string) {
    writeFileSync(output, "");
    const result = runCommand(
      "env",
      [
        "TOOLS_VALIDATION=true",
        `BASE_SHA=${base}`,
        `GITHUB_OUTPUT=${output}`,
        "bash",
        "-e",
        "-c",
        script,
      ],
      dir,
    );
    assert.equal(result.status, expected === "" ? 128 : 0, result.stdout + result.stderr);
    assert.equal(readFileSync(output, "utf8"), expected);
    rmSync(output);
  }

  git("init", "-q");
  mkdirSync(join(dir, "packages/swarmready-tools"), { recursive: true });
  writeFileSync(join(dir, "packages/swarmready-tools/tool.ts"), "export {};\n");
  const base = commit("base");
  writeFileSync(join(dir, "README.md"), "Documentation\n");
  const docs = commit("docs only");
  detect(base, "tools=false\n");
  git("mv", "packages/swarmready-tools/tool.ts", "tool.ts");
  const moved = commit("move tool out of package");
  detect(docs, "tools=true\n");
  writeFileSync(join(dir, "README.md"), "More documentation\n");
  commit("more docs");
  detect(base, "tools=true\n");
  detect(moved, "tools=false\n");
  detect("missing-base", "");
});

await test("merge groups select only Linux and pull requests reject missing, skipped, or failed macOS legs", () => {
  const matrix = matrixWorkflow.jobs.smoke?.strategy?.matrix;
  assert.ok(matrix !== undefined);
  const lists = [...matrix.os.matchAll(/'(\[[^']+\])'/gu)].map(
    (match) => JSON.parse(match[1] ?? "[]") as string[],
  );
  const [linux, full] = lists;
  assert.deepEqual(linux, ["ubuntu-24.04", "ubuntu-24.04-arm"]);
  assert.deepEqual(full, [...linux, "macos-15", "macos-15-intel"]);
  const macOS = full.filter((os) => os.startsWith("macos-"));
  const jobs = macOS.flatMap((os) =>
    matrix.node.map((runtime) => ({
      id: 1,
      name: `matrix / ${os} / ${runtime}`,
      status: "completed",
      conclusion: "success",
    })),
  );
  const [first, ...rest] = jobs;
  assert.ok(first !== undefined);
  for (const [sample, expected] of [
    [jobs, 0],
    [rest, 1],
    [[...jobs, { ...first, id: 2, conclusion: "skipped" }], 1],
    [[...jobs, { ...first, id: 2, conclusion: "failure" }], 1],
  ] as const) {
    const result = runMatrix("require-macos", sample);
    assert.equal(result.status, expected, result.stderr);
    if (expected === 1) assert.match(result.stderr, /gh run rerun 321 --failed/u);
  }
});

function runMatrix(mode: string, jobs: readonly object[]) {
  return runCommand(
    "env",
    [
      "GITHUB_RUN_ID=321",
      process.execPath,
      fileURLToPath(new URL("./tools-matrix.ts", import.meta.url)),
      mode,
    ],
    process.cwd(),
    JSON.stringify([{ jobs }]),
  );
}

await test("main validates every OS and reports failed macOS steps without filing runner cancellations", () => {
  const main = readWorkflow("tools-main");
  assert.deepEqual(main.on.push, { branches: ["main"] });
  assert.deepEqual(main.permissions, { contents: "read" });
  assert.equal(main.jobs.matrix?.uses, workflow.jobs.matrix?.uses);
  assert.equal(main.jobs.matrix?.with, undefined);
  assert.deepEqual(main.jobs["report-macos"]?.permissions, {
    actions: "read",
    contents: "read",
    issues: "write",
  });
  const x64 = "matrix / macos-15-intel / bun";
  const arm = "matrix / macos-15 / bun";
  const unavailable = "matrix / macos-15 / 26.15.0";
  const recovered = "matrix / macos-15-intel / 26.15.0";
  const result = runMatrix("classify-macos", [
    { id: 1, name: x64, conclusion: "failure", steps: [{ conclusion: "failure" }] },
    { id: 2, name: arm, conclusion: "cancelled", steps: [] },
    { id: 3, name: unavailable, conclusion: "failure", steps: [] },
    { id: 4, name: recovered, conclusion: "failure", steps: [{ conclusion: "failure" }] },
    { id: 5, name: recovered, conclusion: "success" },
    {
      id: 6,
      name: "matrix / ubuntu-24.04 / bun",
      conclusion: "failure",
      steps: [{ conclusion: "failure" }],
    },
  ]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    failed: [x64],
    runnerFailures: [arm, unavailable],
  });
});

await test("main pushes use the rehearsal version", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tools-main-version-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const output = join(dir, "output");
  const script = fileURLToPath(
    new URL("../packages/swarmready-tools/npm/version.sh", import.meta.url),
  );
  const result = runCommand(
    "env",
    [
      "GITHUB_EVENT_NAME=push",
      "GITHUB_REF_TYPE=branch",
      `GITHUB_OUTPUT=${output}`,
      "bash",
      "-e",
      script,
    ],
    dir,
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(readFileSync(output, "utf8"), "version=999999.0.0\n");
});
