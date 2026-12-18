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
  member: 'import * as git from "./git.ts"; export const run = git.inspectGit;',
  awaited:
    'import { inspectRemote } from "./git.ts"; export async function run(...args) { return await inspectRemote(...args); }',
  asserted: 'import { inspectGit } from "./git.ts"; export const run = inspectGit as unknown;',
  satisfies:
    'import { inspectGit } from "./git.ts"; export const run = inspectGit satisfies Function;',
  outside: 'import "../../../../packages/swarmready/src/config-ratchet/git.ts";',
  namedMember: 'import {inspectGit} from "./git.ts"; export const call=inspectGit.call;',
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
  neverCast: 'import {inspectGit} from "./git.ts"; inspectGit("git" as never, "/", []);',
  cast: 'inspectGit("git" as unknown as ResolvedProgram, "/", []);',
  doubleSlashLauncher: 'export { inspectGit } from ".//git.ts";',
  fileUrlLauncher:
    'export { inspectGit } from "file:///x/packages/swarmready-tools/src/worktree/git.ts";',
  absoluteLauncher:
    'export { inspectGit } from "/x/packages/swarmready-tools/src/worktree/git.ts";',
  computedBuiltin: '(process as any)["getBuiltin" + "Module"]("node:module");',
  aliasedProcess: 'const p = globalThis.process; p[key]("node:module");',
  passedProcess: 'Reflect.get(process, key)("node:module");',
})) {
  void test("worktree program rejects " + name, () => {
    assert.equal(checkProgramImports(new Map([[probe, source]])).length, 1);
  });
}

for (const target of [
  "../../../../tools/git.ts",
  "../../../../packages/swarmready/src/config-ratchet/git.ts",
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

for (const [name, source] of Object.entries({
  unrelatedSpread:
    'import {inspectGit} from "./git.ts"; export function list(...paths){return join(...paths);} ',
  fixed:
    'import { inspectGit } from "./git.ts"; export function readHead(p, repo) { return inspectGit(p, repo, ["rev-parse", "HEAD"]); }',
  arrow:
    'import { inspectGit } from "./git.ts"; export const version = (p, repo) => inspectGit(p, repo, ["--version"]);',
  remote:
    'import { inspectRemote } from "./git.ts"; export async function refs(p, repo) { return await inspectRemote(p, repo, ["ls-remote"], 1000); }',
  never: "export function check(k: string) { return unreachable(k as never); }",
})) {
  void test("worktree code allows " + name, () => {
    assert.deepEqual(checkProgramImports(new Map([[probe, source]])), []);
  });
}

void test("unrelated tools can define their own gitProgram", () => {
  assert.deepEqual(
    checkProgramImports(
      new Map([
        [
          "tools/other.ts",
          'function gitProgram() { return "git"; } export const label = gitProgram();',
        ],
      ]),
    ),
    [],
  );
});

for (const name of [
  "realpathSync",
  "accessSync",
  "statSync",
  "spawnSync",
  "execFileSync",
  "execSync",
]) {
  void test("WL-stalled-fuse rejects " + name + " outside git.ts", () => {
    const module =
      name.startsWith("exec") || name === "spawnSync" ? "node:child_process" : "node:fs";
    for (const source of [
      "import { " + name + ' as call } from "' + module + '"; call(path)',
      'import * as fs from "' + module + '"; fs["' + name + '"](path)',
      "const { " + name + ': call } = await import("' + module + '"); call(path)',
    ]) {
      const errors = checkProgramImports(new Map([[probe, source]]));
      assert.ok(errors.some((message) => message.includes("supervised async runner")));
      assert.deepEqual(checkProgramImports(new Map([["worktree/git.ts", source]])), []);
    }
  });
}

for (const [name, source, file = probe] of [
  ["barrel", 'export { realpathSync as r } from "node:fs"'],
  [
    "helper",
    'import { accessSync } from "fs"; export const check = accessSync',
    "shared/helper.ts",
  ],
  ["shared barrel", 'export { statSync as s } from "node:fs"', "shared/helper.ts"],
  [
    "scanner alias",
    'import {statSync} from "fs"; export const s=statSync',
    "worktree/linux-process.ts",
  ],
  [
    "scanner wrapper",
    'import {statSync} from "fs"; export const s=p=>statSync(p)',
    "worktree/linux-process.ts",
  ],
  ["template", 'import * as fs from "fs"; fs[`statSync`](p)'],
  ["concatenation", 'import * as fs from "fs"; fs["stat"+"Sync"](p)'],
  ["key", 'import * as fs from "fs"; fs[k](p)'],
  ["computed pattern", 'import * as fs from "fs"; const {["stat"+"Sync"]:s}=fs'],
  ["reflection", 'import * as fs from "fs"; Reflect.get(fs, "accessSync")'],
  ["default", 'import fs from "fs"; fs.realpathSync(p)'],
  ["default pattern", 'import fs from "fs"; const {realpathSync:r}=fs'],
  ["dynamic", 'const fs=await import("node:fs"); fs[k](p)'],
  ["require sync", 'require("child_process").spawnSync("git")'],
  ["require async", 'require("child_process").spawn("git")'],
  ["require computed", 'require("child_process")[k]("git")'],
  ["builtin", '(process as any)["getBuiltin"+"Module"]("node:child_process")[k]()'],
  ["observe", 'import {observe as run} from "./git.ts"'],
  ["container scanner outside worker", 'import {scanRealpath} from "./git.ts"'],
  ["exists", 'import {existsSync} from "fs"'],
  ["promises", 'import {realpath} from "node:fs/promises"'],
  ["tool entry", 'import {accessSync} from "node:fs"', "tools/worktree.ts"],
  ["scanner access", 'import {accessSync} from "node:fs"', "worktree/linux-process.ts"],
  ["launcher barrel", 'export * from "./git.ts"'],
  ["launcher namespace", 'import * as runner from "./git.ts"; runner[k]()'],
  ["fs promises namespace", 'import * as fs from "fs/promises"; fs[k](p)'],
] as const) {
  void test("WL-stalled-fuse rejects " + name, () => {
    const files = new Map<string, string>([[file, source]]);
    if (file === "shared/helper.ts") files.set(probe, 'import "../shared/helper.ts"');
    assert.ok(checkProgramImports(files).length > 0);
  });
}

for (const [name, source, file = probe] of [
  ["named", 'import { withGitSelection } from "./git-program.ts";'],
  ["alias", 'import { withGitSelection as pass } from "./git-program.ts";'],
  ["namespace", 'import * as gp from "./git-program.ts"; gp.withGitSelection(run);'],
  ["query", 'import { withGitSelection } from "./git-program.ts?copy";'],
  ["dynamic", 'const { withGitSelection } = await import("./git-program.ts");'],
  ["re-export", 'export { withGitSelection } from "./git-program.ts";'],
  ["barrel", 'export * from "../worktree/git-program.ts";', "shared/bridge.ts"],
  ["namespace export", 'export * as gp from "./git-program.ts";'],
  ["gate", 'import { withGitSelection } from "../git-program.ts";', "worktree/gates/probe.ts"],
  [
    "tool entry",
    'import { withGitSelection } from "../worktree/git-program.ts";',
    "tools/worktree.ts",
  ],
] as const) {
  void test("worktree program rejects a Git selection outside inventory via " + name, () => {
    const errors = checkProgramImports(new Map([[file, source]]));
    assert.equal(errors.length, 1);
    assert.match(errors[0] ?? "", /Start a Git selection only in worktree\/inventory\.ts/u);
  });
}

void test("worktree program allows the approved Git selection entry and pass readers", () => {
  assert.deepEqual(
    checkProgramImports(
      new Map([
        [
          "worktree/inventory.ts",
          'import { gitProgram, withGitSelection } from "./git-program.ts";',
        ],
        [
          probe,
          'import { gitProgram, requireProgram, type ResolvedProgram } from "./git-program.ts";',
        ],
        ["worktree/gates/probe.ts", 'import { requireProgram } from "../git-program.ts";'],
        ["worktree/types.ts", 'import type * as gp from "./git-program.ts";'],
      ]),
    ),
    [],
  );
});

const inventoryEntry = "worktree/inventory.ts";
const gate = "worktree/gates/probe.ts";
for (const [name, files] of [
  ["hex escape", [[probe, 'const m = await import("./git-\\x70rogram.ts");']]],
  ["unicode escape", [[probe, 'const m = await import("./git-\\u0070rogram.ts");']]],
  ["unicode brace", [[probe, 'const m = await import("./git-\\u{70}rogram.ts");']]],
  [
    "file URL",
    [
      [
        probe,
        'import { withGitSelection } from "file:///x/packages/swarmready-tools/src/worktree/git-program.ts";',
      ],
    ],
  ],
  [
    "dynamic file URL",
    [[probe, 'await import("file:///packages/swarmready-tools/src/worktree/git-program.ts");']],
  ],
  [
    "absolute path",
    [[probe, 'await import("/x/packages/swarmready-tools/src/worktree/git-program.ts");']],
  ],
  ["encoded slash", [[probe, 'await import("./%2f");']]],
  ["escaped encoded slash", [[probe, 'await import("./git\\x252fprogram.ts");']]],
  ["parenthesized", [["tools/other.ts", 'await import(("../worktree/git-program.ts"));']]],
  [
    "computed outside worktree",
    [["tools/other.ts", 'await import("../worktree/git-" + "program.ts");']],
  ],
  ["template", [["tools/other.ts", "await import(`../worktree/git-program.ts`);"]]],
  [
    "require",
    [["tools/other.ts", 'const { withGitSelection } = require("../worktree/git-program.ts");']],
  ],
  [
    "createRequire",
    [
      [
        "tools/other.ts",
        'import { createRequire } from "node:module"; createRequire(import.meta.url)("../worktree/git-program.ts");',
      ],
    ],
  ],
  ["URL", [[probe, 'new URL("./git-program.ts", import.meta.url);']]],
  ["entry re-export", [[inventoryEntry, 'export { withGitSelection } from "./git-program.ts";']]],
  ["entry barrel", [[inventoryEntry, 'export * from "./git-program.ts";']]],
  [
    "entry export",
    [
      [
        inventoryEntry,
        'import { withGitSelection } from "./git-program.ts"; export { withGitSelection };',
      ],
    ],
  ],
  [
    "entry default",
    [
      [
        inventoryEntry,
        'import { withGitSelection } from "./git-program.ts"; export default withGitSelection;',
      ],
    ],
  ],
  [
    "entry alias",
    [
      [
        inventoryEntry,
        'import { withGitSelection } from "./git-program.ts"; export const start = withGitSelection;',
      ],
    ],
  ],
  [
    "entry forward",
    [
      [
        inventoryEntry,
        'import { withGitSelection } from "./git-program.ts"; export function start(f) { return withGitSelection(f); }',
      ],
    ],
  ],
  [
    "entry wrapped callback",
    [
      [
        inventoryEntry,
        'import { withGitSelection } from "./git-program.ts"; export function start(f) { return withGitSelection(() => f()); }',
      ],
    ],
  ],
  ["double slash", [[probe, 'import { withGitSelection } from ".//git-program.ts";']]],
  ["dynamic double slash", [[probe, 'await import(".//git-program.ts");']]],
  [
    "double slash after parent",
    [[probe, 'import { withGitSelection } from "./gates/..//git-program.ts";']],
  ],
  ["triple slash", [[probe, 'import { withGitSelection } from ".///git-program.ts";']]],
  [
    "double slash file URL",
    [
      [
        probe,
        'import { withGitSelection } from "file:///x/packages/swarmready-tools/src/worktree//git-program.ts";',
      ],
    ],
  ],
  [
    "double slash absolute path",
    [[probe, 'await import("/x/packages/swarmready-tools/src/worktree//git-program.ts");']],
  ],
  ["double slash re-export", [[probe, 'export { withGitSelection } from ".//git-program.ts";']]],
  ["double slash URL", [[probe, 'new URL(".//git-program.ts", import.meta.url);']]],
  [
    "entry double slash alias",
    [
      [
        inventoryEntry,
        'import { withGitSelection } from ".//git-program.ts"; export const leak = withGitSelection;',
      ],
    ],
  ],
  [
    "entry callee shadowed by a parameter",
    [
      [
        inventoryEntry,
        'import { withGitSelection } from "./git-program.ts"; function inspect() { return 1; } export function start(inspect) { return withGitSelection(() => inspect()); }',
      ],
    ],
  ],
  [
    "entry callee shadowed by a local",
    [
      [
        inventoryEntry,
        'import { withGitSelection } from "./git-program.ts"; function inspect() { return 1; } export function start(cb) { const inspect = cb; return withGitSelection(() => inspect()); }',
      ],
    ],
  ],
  [
    "entry callback argument call",
    [
      [
        inventoryEntry,
        'import { withGitSelection } from "./git-program.ts"; function inspect(x) { return x; } export function start(cb) { return withGitSelection(() => inspect(cb())); }',
      ],
    ],
  ],
  [
    "entry callback parameter",
    [
      [
        inventoryEntry,
        'import { withGitSelection } from "./git-program.ts"; function inspect(x) { return x; } export function start() { return withGitSelection((x) => inspect(x)); }',
      ],
    ],
  ],
  [
    "entry namespace",
    [[inventoryEntry, 'import * as gp from "./git-program.ts"; gp.withGitSelection(() => run());']],
  ],
] as const) {
  void test("worktree program rejects a Git selection route via " + name, () => {
    const errors = checkProgramImports(new Map(files));
    assert.ok(
      errors.some((e) => /withGitSelection|Git selection/u.test(e)),
      name + ": " + errors.join("\n"),
    );
  });
}

void test("the entry point may start a pass that calls its own function", () => {
  assert.deepEqual(
    checkProgramImports(
      new Map([
        [
          inventoryEntry,
          'import { withGitSelection } from "./git-program.ts"; async function inspect(o, r) { return [o, r]; } export async function inventory(o, r) { return withGitSelection(() => inspect(o, r)); }',
        ],
        [
          gate,
          'import { gitProgram } from "../git-program.ts"; export const g = () => gitProgram();',
        ],
      ]),
    ),
    [],
  );
});
