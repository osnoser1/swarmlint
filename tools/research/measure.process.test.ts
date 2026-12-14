import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import { repositoryRoot, runCommand } from "../git.ts";
import { measure } from "./measure.ts";
import { fixture, repoFixture, write } from "./test-fixture.ts";

const config = "engine/.oxlintrc.json";

void test("measures compiler flags using the directory of an unreadable script config", (context) => {
  const dir = fixture(context);
  const scriptConfig = "engine/oxlint.config.ts";
  const target = repoFixture(dir, {
    [scriptConfig]: "this is not a config",
    "engine/tsconfig.json": '{"compilerOptions":{"strict":false},"files":["example.ts"]}',
    "engine/example.ts":
      'export const invalid: number = "baseline error";\nexport function inspect(input) { return input; }',
  });
  const tsconfigFlags = write(dir, "flags.txt", "strict\nunknownFlag\nnoUnusedLocals");
  const result = measure({ ...target, config: scriptConfig, tsconfigFlags, noInstall: true });
  assert.equal(result.tsconfigBaseline, 1);
  assert.deepEqual(result.tsconfigFlags, [
    { flag: "strict", value: true, count: 2, delta: 1 },
    { flag: "noUnusedLocals", value: true, count: 1, delta: 0 },
  ]);
  const [failed] = result.errors;
  assert.ok(failed);
  assert.equal(failed.kind, "flag");
  assert.match(failed.message, /TS5023.*unknownFlag/u);
});

void test("measures a TS base with imports, inherited rules, and overrides using pinned Oxlint", (context) => {
  const dir = fixture(context);
  const target = repoFixture(dir, {
    "engine/oxlint.config.ts":
      'import base from "./base.ts"; export default { extends: [base], ignorePatterns: ["ignored.ts"], rules: { "no-console": "off", "no-debugger": "off" }, overrides: [{ files: ["skip.ts"], rules: { "no-console": "off" } }] };',
    "engine/base.ts": 'export default { plugins: ["typescript"], rules: { "no-console": "off" } };',
    "engine/test.ts": "console.log(1);",
    "engine/skip.ts": "console.log(1);",
    "engine/ignored.ts": "console.log(1);",
  });
  const candidates = write(dir, "candidates.txt", "eslint/no-console");
  const result = measure({
    ...target,
    config: "engine/oxlint.config.ts",
    candidates,
    noInstall: true,
  });
  assert.deepEqual(result.rules, [{ id: "eslint/no-console", count: 1, files: { "test.ts": 1 } }]);
});

void test("compiler options can add JavaScript inputs to the baseline project", (context) => {
  const dir = fixture(context);
  const target = repoFixture(dir, {
    [config]: "{}",
    "engine/tsconfig.json": '{"include":["src/*"]}',
    "engine/src/baseline.ts": "export {};",
    "engine/src/probe.js": '/** @type {number} */ export const probe = "wrong";',
  });
  const tsconfigFlags = write(dir, "flags.txt", "checkJs");
  const result = measure({ ...target, config, tsconfigFlags, noInstall: true });
  assert.deepEqual(result.errors, []);
  assert.equal(result.tsconfigBaseline, 0);
  assert.deepEqual(result.tsconfigFlags, [{ flag: "checkJs", value: true, count: 1, delta: 1 }]);
});

void test("the measurement CLI reports partial results when a rule or baseline fails", (context) => {
  const dir = fixture(context);
  const target = repoFixture(dir, {
    [config]: "{}",
    "engine/tsconfig.json": "{invalid",
    "engine/probe.ts": "console.log(1);",
  });
  const candidates = write(dir, "candidates.txt", "eslint/no-console\nno-such-plugin/no-such-rule");
  const flags = write(dir, "flags.txt", "strict");
  const script = path.join(repositoryRoot(), "tools/research/measure.ts");
  const result = runCommand(
    process.execPath,
    [
      script,
      "--repo",
      target.repo,
      "--commit",
      target.commit,
      "--config",
      config,
      "--candidates",
      candidates,
      "--tsconfig-flags",
      flags,
      "--no-install",
    ],
    dir,
  );
  assert.equal(result.status, 1);
  const output = JSON.parse(result.stdout) as ReturnType<typeof measure>;
  assert.deepEqual(output.rules, [{ id: "eslint/no-console", count: 1, files: { "probe.ts": 1 } }]);
  assert.equal(output.tsconfigBaseline, null);
  assert.deepEqual(
    output.errors.map(({ kind }) => kind),
    ["candidate", "baseline"],
  );
  assert.match(result.stderr, /^Error in candidate no-such-plugin\/no-such-rule: .+$/mu);
  assert.match(result.stderr, /^Error in baseline tsconfig baseline: .+$/mu);
});
