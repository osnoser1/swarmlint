import assert from "node:assert/strict";
import { test } from "node:test";

import { checkProgramImports } from "./lint-checks/worktree-program.ts";

const probe = "worktree/probe.ts";
for (const [name, source] of Object.entries({
  createRequire:
    'import { createRequire as load } from "node:module"; load(import.meta.url)("child_process");',
  getBuiltinModule: 'globalThis.process["getBuiltinModule"]("node:child_process");',
  destructured: 'const {getBuiltinModule: load} = process; load("child_process");',
  computed: 'import("node:" + "child_process");',
  variable: 'const name = "node:child_process"; import(name);',
  child: 'export * from "child_process";',
  launcher: 'export { inspectGit } from "./git.ts";',
  alias: 'import { observe as run } from "./git.ts"; export { run };',
  defaultExport: 'import * as git from "./git.ts"; export default git;',
  cast: 'inspectGit("git" as unknown as ResolvedProgram, "/", []);',
})) {
  void test("worktree program rejects " + name, () => {
    assert.equal(checkProgramImports(new Map([[probe, source]])).length, 1);
  });
}

for (const target of [
  "./process.ts",
  "./git.ts",
  "../test/worktree-process.ts",
  "../worktree/git.ts",
]) {
  void test("worktree program rejects a shared bridge to " + target, () => {
    const files = new Map([
      [probe, 'import * as bridge from "../shared/bridge.ts";'],
      ["shared/bridge.ts", 'export * from "' + target + '";'],
    ]);
    assert.equal(checkProgramImports(files).length, 1);
  });
}

void test("worktree code can import the launcher directly", () => {
  assert.deepEqual(
    checkProgramImports(
      new Map([
        [probe, 'import { inspectGit } from "./git.ts";'],
        ["worktree/git.ts", 'import { spawn } from "node:child_process";'],
        ["worktree/probe.test.ts", 'import "../test/worktree-process.ts";'],
      ]),
    ),
    [],
  );
});
