import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { git } from "./git.ts";
import { object, parseJson, readText } from "./io.ts";
import type { Runner } from "./measure-rules.ts";
import { measure } from "./measure.ts";
import { fixture, repoFixture, write } from "./test-fixture.ts";

const config = "engine/.oxlintrc.json";
const plugin = "./plugin.mjs";

void test("explains missing and unsupported base configs", (context) => {
  const dir = fixture(context);
  const target = repoFixture(dir, { "oxlint.config.yaml": "{}" });
  const candidates = write(dir, "candidates.txt", "eslint/no-console");
  const run: Runner = () => ({ status: 0, stdout: "v1", stderr: "" });
  assert.throws(
    () => measure({ ...target, config: "missing.json", candidates, noInstall: true }, run),
    /config.*missing\.json.*--config/iu,
  );
  assert.throws(
    () => measure({ ...target, config: "oxlint.config.yaml", candidates, noInstall: true }, run),
    /config.*JSON.*JavaScript.*--config/iu,
  );
});

void test("measures only the candidate in a detached worktree and preserves existing config paths", (context) => {
  const dir = fixture(context);
  const { repo, commit } = repoFixture(dir, {
    [config]: JSON.stringify({ jsPlugins: [plugin], rules: { "eslint/no-console": "warn" } }),
    "engine/plugin.mjs": "export default {};",
    "engine/example.ts": "export const value = 1;",
  });
  const before = git(repo, "worktree", "list", "--porcelain");
  const candidates = write(dir, "candidates.txt", '# probe\neslint/max-params {"max":4}\n');
  const calls: string[][] = [];
  let worktree = "";
  const run: Runner = (program, args, cwd) => {
    assert.equal(program, "pnpm");
    calls.push(args);
    worktree = path.dirname(cwd);
    assert.notEqual(worktree, repo);
    assert.equal(git(cwd, "rev-parse", "HEAD").trim(), commit);
    if (args[0] === "install") return { status: 0, stdout: "", stderr: "" };
    if (args.includes("--version"))
      return { status: 0, stdout: `${args[1] ?? ""} version\n`, stderr: "" };
    const temporary = path.join(cwd, args[3] ?? "");
    const base = object(parseJson(readText(temporary), temporary));
    assert.deepEqual(base.jsPlugins, [plugin]);
    assert.deepEqual(base.rules, {
      "eslint/no-console": "warn",
      "eslint/max-params": ["error", { max: 4 }],
    });
    if (args.includes("--debug"))
      return { status: 1, stdout: "Rule timings:\nrule 1ms", stderr: "" };
    const diagnostics = [
      { code: "eslint(max-params)", filename: "example.ts" },
      { code: "eslint(max-params)", filename: "example.ts" },
      { code: "other(max-params)", filename: "ignored.ts" },
      { code: "eslint(no-console)", filename: "ignored.ts" },
    ];
    return { status: 1, stdout: JSON.stringify({ diagnostics }), stderr: "" };
  };
  const result = measure({ repo, commit, config, candidates, timings: true }, run);
  assert.deepEqual(result.rules, [
    {
      id: "eslint/max-params",
      options: { max: 4 },
      count: 2,
      files: { "example.ts": 2 },
      timings: { output: "Rule timings:\nrule 1ms" },
    },
  ]);
  assert.deepEqual(calls[0], ["install", "--frozen-lockfile"]);
  assert.deepEqual(calls.slice(1, 4), [
    ["exec", "node", "--version"],
    ["exec", "oxlint", "--version"],
    ["exec", "tsrs", "--version"],
  ]);
  assert.deepEqual(result.versions, {
    node: "node version",
    oxlint: "oxlint version",
    tsrs: "tsrs version",
  });
  assert.equal(calls.length, 6);
  assert.equal(existsSync(worktree), false);
  assert.equal(git(repo, "worktree", "list", "--porcelain"), before);
  assert.equal(git(repo, "status", "--porcelain"), "");
});

void test("collects metric values and measures one compiler flag per run without installing", (context) => {
  const dir = fixture(context);
  const target = repoFixture(dir, { [config]: "{ // JSONC\n }\n" });
  const candidates = write(dir, "candidates.txt", '@eslint/complexity {"variant":"modified"}');
  const tsconfigFlags = write(dir, "flags.txt", "strict\nnoUnusedLocals false\n");
  const calls: string[][] = [];
  const run: Runner = (program, args, cwd) => {
    assert.notEqual(program, "pnpm");
    calls.push([program, ...args]);
    if (args[0] === "--version") return { status: 0, stdout: `${program} version\n`, stderr: "" };
    if (program === "node") {
      assert.equal(path.basename(args[0] ?? ""), "compiler-diagnostics.ts");
      return {
        status: 0,
        stdout: JSON.stringify({ count: args.includes("--strict") ? 2 : 1 }),
        stderr: "",
      };
    }
    const temporary = path.join(cwd, args[1] ?? "");
    const temporaryConfig = object(parseJson(readText(temporary), temporary));
    assert.deepEqual(temporaryConfig.rules, {
      "eslint/complexity": ["error", { max: 1, variant: "modified" }],
    });
    const diagnostics = [
      {
        code: "eslint(complexity)",
        filename: "test.ts",
        message: "function has a complexity of 11.",
        labels: [{ span: { line: 1, column: 2 } }],
      },
    ];
    return { status: 1, stdout: JSON.stringify({ diagnostics }), stderr: "" };
  };
  const result = measure(
    { ...target, config, candidates, tsconfigFlags, noInstall: true, perFunction: true },
    run,
  );
  assert.deepEqual(result.tsconfigFlags, [
    { flag: "strict", value: true, count: 2, delta: 1 },
    { flag: "noUnusedLocals", value: false, count: 1, delta: 0 },
  ]);
  assert.equal(result.tsconfigBaseline, 1);
  assert.deepEqual(
    calls
      .filter(([program, first]) => program === "node" && first !== "--version")
      .map(([, , , ...args]) => args),
    [[], ["--strict", "true"], ["--noUnusedLocals", "false"]],
  );
  const value = result.rules[0]?.values?.[0];
  assert.deepEqual(value, {
    value: 11,
    line: 1,
    column: 2,
    file: "test.ts",
    message: "function has a complexity of 11.",
    action: "Compare this value with your proposed threshold.",
  });
});

void test("removes the detached worktree after command failure", (context) => {
  const dir = fixture(context);
  const target = repoFixture(dir, { [config]: "{}" });
  const candidates = write(dir, "candidates.txt", "invalid/rule");
  let worktree = "";
  const result = measure(
    { ...target, config, candidates, noInstall: true },
    (program, args, cwd) => {
      worktree = path.dirname(cwd);
      if (args[0] === "--version") return { status: 0, stdout: `${program} version\n`, stderr: "" };
      return { status: 1, stdout: "", stderr: "Unknown plugin." };
    },
  );
  assert.deepEqual(result.rules, []);
  assert.match(result.errors[0]?.message ?? "", /Check the base config and rule/u);
  assert.equal(existsSync(worktree), false);
  assert.equal(git(target.repo, "status", "--porcelain"), "");
});

void test(
  "runs pinned Oxlint against a real TypeScript fixture",
  {
    skip: process.env.SWARMREADY_RESEARCH_IT !== "1",
  },
  (context) => {
    const dir = fixture(context);
    const target = repoFixture(dir, {
      [config]: '{"plugins":["typescript"]}',
      "engine/test.ts":
        "export function lengths(a: number, b: number) { if (a) return a; return b; }\nexport const probe: any = 1;\n",
    });
    const candidates = write(dir, "candidates.txt", "eslint/max-params\neslint/complexity");
    const result = measure({
      ...target,
      config,
      candidates,
      noInstall: true,
      perFunction: true,
      timings: true,
    });
    assert.deepEqual(
      result.rules.map(({ count }) => count),
      [1, 1],
    );
    assert.deepEqual(
      result.rules.map(({ values }) => values?.[0]?.value),
      [2, 2],
    );
    assert.match(result.rules[0]?.timings?.output ?? "", /Rule timings:/u);
    assert.match(result.versions.oxlint ?? "", /1\.97\.0/u);

    const alias = write(dir, "alias.txt", "@typescript-eslint/no-explicit-any");
    const aliasRun = measure({ ...target, config, candidates: alias, noInstall: true });
    assert.deepEqual(aliasRun.rules, [
      { id: "typescript/no-explicit-any", count: 1, files: { "test.ts": 1 } },
    ]);
  },
);

void test("explains how to supply missing tools when installation is disabled", (context) => {
  const dir = fixture(context);
  const target = repoFixture(dir, { [config]: "{}" });
  const candidates = write(dir, "candidates.txt", "eslint/no-console");
  assert.throws(
    () =>
      measure({ ...target, config, candidates, noInstall: true }, (program) => {
        if (program === "oxlint") throw new Error("spawn oxlint ENOENT");
        return { status: 0, stdout: "v1\n", stderr: "" };
      }),
    /oxlint.*PATH.*--no-install/u,
  );
});

void test("preserves the error from an installed tool that fails its version check", (context) => {
  const dir = fixture(context);
  const target = repoFixture(dir, { [config]: "{}" });
  const candidates = write(dir, "candidates.txt", "eslint/no-console");
  assert.throws(
    () =>
      measure({ ...target, config, candidates, noInstall: true }, (program) => {
        if (program === "oxlint") return { status: 2, stdout: "", stderr: "unsupported CPU" };
        return { status: 0, stdout: "v1\n", stderr: "" };
      }),
    /oxlint version.*unsupported CPU.*oxlint --version/u,
  );
});

void test("keeps successful candidates and flags around parse and tool failures", (context) => {
  const dir = fixture(context);
  const target = repoFixture(dir, { [config]: "{}" });
  const candidates = write(
    dir,
    "candidates.txt",
    "eslint/no-console\nnot?a-rule\nunknown/rule\neslint/no-alert",
  );
  const tsconfigFlags = write(dir, "flags.txt", "strict\n--bad\nunknownFlag\nnoUnusedLocals");
  const result = measure(
    { ...target, config, candidates, tsconfigFlags, noInstall: true },
    (program, args, cwd) => {
      if (args[0] === "--version") return { status: 0, stdout: "v1", stderr: "" };
      if (program === "node") {
        if (args.includes("--unknownFlag")) throw new Error("unsupported flag");
        return { status: 0, stdout: '{"count":0}', stderr: "" };
      }
      const temporary = path.join(cwd, args[1] ?? "");
      const rules = object(object(parseJson(readText(temporary), temporary)).rules);
      if (Object.hasOwn(rules, "unknown/rule"))
        return { status: 1, stdout: "", stderr: "Unknown plugin." };
      return { status: 0, stdout: '{"diagnostics":[]}', stderr: "" };
    },
  );
  assert.deepEqual(
    result.rules.map(({ id }) => id),
    ["eslint/no-console", "eslint/no-alert"],
  );
  assert.deepEqual(
    result.tsconfigFlags.map(({ flag }) => flag),
    ["strict", "noUnusedLocals"],
  );
  assert.deepEqual(
    result.errors.map(({ kind, entry }) => [kind, entry]),
    [
      ["candidate", "not?a-rule"],
      ["candidate", "unknown/rule"],
      ["flag", "--bad"],
      ["flag", "unknownFlag"],
    ],
  );
});
