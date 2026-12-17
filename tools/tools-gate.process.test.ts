import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { parse } from "yaml";

import { runCommand } from "./git.ts";

interface Job {
  needs?: string[];
  if?: string;
  steps: { run?: string; env?: Record<string, string> }[];
}

const workflow = parse(
  readFileSync(new URL("../.github/workflows/tools-release.yml", import.meta.url), "utf8"),
) as { on: Record<string, unknown>; jobs: Partial<Record<string, Job>> };

await test("tools-gate reports on PRs and merge groups after build and matrix", () => {
  assert.equal(workflow.on.pull_request, null);
  assert.equal(workflow.on.merge_group, null);
  const gate = workflow.jobs["tools-gate"];
  assert.ok(gate !== undefined);
  assert.deepEqual(gate.needs, ["changes", "build", "matrix"]);
  assert.match(gate.if ?? "", /^always\(\)/u);
  assert.match(workflow.jobs.build?.if ?? "", /needs\.changes\.outputs\.tools == 'true'/u);
});

const gateRows = [
  ["docs only", "success", "false", "skipped", "skipped", 0],
  ["all matrix legs pass", "success", "true", "success", "success", 0],
  ["one matrix leg fails", "success", "true", "success", "failure", 1],
  ["build skipped", "success", "true", "skipped", "skipped", 1],
  ["build cancelled", "success", "true", "cancelled", "skipped", 1],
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
        "bash",
        "-e",
        "-c",
        step.run,
      ],
      process.cwd(),
    );
    assert.equal(result.status, expected, result.stdout + result.stderr);
    if (expected === 1) assert.match(result.stdout, /::error::.*rerun tools-gate/u);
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
  assert.equal(
    step.env?.BASE_SHA,
    "${{ github.event.pull_request.base.sha || github.event.merge_group.base_sha }}",
  );
  const output = join(dir, "output");
  function detect(base: string, expected: string) {
    writeFileSync(output, "");
    const result = runCommand(
      "env",
      [`BASE_SHA=${base}`, `GITHUB_OUTPUT=${output}`, "bash", "-e", "-c", script],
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
