import assert from "node:assert/strict";
import { test } from "node:test";

import { checkProgramImports } from "./lint-checks/worktree-program.ts";

const probe = "worktree/probe.ts";
for (const [name, source] of Object.entries({
  createRequire:
    'import { createRequire as load } from "node:module"; load(import.meta.url)("child_process");',
  moduleInstance: 'import Module from "node:module"; new Module().require("child_process");',
  moduleLoad: 'import Module from "module"; Module._load("child_process");',
  dynamicModule: 'await import("node:module");',
  nodeWorker: 'import { Worker } from "node:worker_threads";',
  bareWorker: 'import { Worker } from "worker_threads";',
  nodeVm: 'import vm from "node:vm";',
  bareVm: 'import vm from "vm";',
  getBuiltinModule: 'globalThis.process["getBuiltinModule"]("node:child_process");',
  destructured: 'const {getBuiltinModule: load} = process; load("child_process");',
  computed: 'import("node:" + "child_process");',
  variable: 'const name = "node:child_process"; import(name);',
  child: 'export * from "child_process";',
  launcher: 'export { inspectGit } from "./git.ts";',
  alias: 'import { observe as run } from "./git.ts"; export { run };',
  defaultExport: 'import * as git from "./git.ts"; export default git;',
  constant: 'import { inspectGit } from "./git.ts"; export const run = inspectGit;',
  object: 'import { inspectGit } from "./git.ts"; export const api = { inspectGit };',
  defaultObject: 'import { inspectGit } from "./git.ts"; export default { run: inspectGit };',
  wrapper:
    'import { inspectGit } from "./git.ts"; export function run(...args) { return inspectGit(...args); }',
  arrow:
    'import { inspectGit as run } from "./git.ts"; export const fn = (...args) => run(...args);',
  separate: 'import { inspectGit } from "./git.ts"; const run = inspectGit; export {run};',
  aliasCast:
    'import type {ResolvedProgram as P} from "./git-program.ts"; inspectGit("git" as unknown as P, "/", []);',
  qualifiedCast:
    'import type * as gp from "./git-program.ts"; inspectGit("git" as unknown as gp.ResolvedProgram, "/", []);',
  neverCast: 'inspectGit("git" as never, "/", []);',
  selection: 'import { gitProgram as select } from "./git-program.ts"; select();',
  cast: 'inspectGit("git" as unknown as ResolvedProgram, "/", []);',
})) {
  void test("worktree program rejects " + name, () => {
    assert.equal(checkProgramImports(new Map([[probe, source]])).length, 1);
  });
}

for (const target of [
  "../../../../tools/git.ts",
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

void test("only inventory selects Git, once", () => {
  const files = new Map([
    ["worktree/inventory.ts", 'import {gitProgram} from "./git-program.ts"; gitProgram();'],
  ]);
  assert.deepEqual(checkProgramImports(files), []);
  files.set("worktree/inventory.ts", files.get("worktree/inventory.ts") + "gitProgram();");
  assert.equal(checkProgramImports(files).length, 1);
});
