import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { runCommand } from "../git.ts";
import { object, parseJson } from "./io.ts";
import { fixture, repoFixture, write } from "./test-fixture.ts";

const cli = fileURLToPath(new URL("./rule-timing.ts", import.meta.url));
const config = '{ "categories": { "correctness": "off" } }';

void test("measures an isolated toggle with the same tracked files in both configs", (context) => {
  const { repo, commit } = repoFixture(fixture(context), {
    ".oxlintrc.json": '{ "extends": ["./lint/base.jsonc"], "ignorePatterns": ["ignored.js"] }',
    "lint/base.jsonc": config,
    "source file.js": "if (true) {}",
    "ignored.js": "if (true) {}",
    "nested/.oxlintrc.json": '{ "rules": { "no-empty": "off" } }',
    "nested/file.js": "try { throw Error(); } catch {}",
  });
  write(repo, "untracked.js", "if (true) {}");
  const before = readdirSync(repo);
  const result = runCommand(
    process.execPath,
    [
      cli,
      "eslint/no-empty",
      "--options",
      '{"allowEmptyCatch":true}',
      "--pairs",
      "2",
      "--dir",
      repo,
    ],
    repo,
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout.trim().split("\n").length, 1);
  const output = object(parseJson(result.stdout, "timing result"));
  assert.equal(output.sha, commit);
  assert.equal(output.files, 2);
  assert.equal(output.pairs, 2);
  assert.equal(object(output.control).rules, 0);
  assert.equal(object(output.control).diagnostics, 0);
  assert.equal(object(output.toggled).rules, 1);
  assert.equal(object(output.toggled).diagnostics, 1);
  assert.equal(typeof output.pairedMedianDeltaMs, "number");
  assert.deepEqual(readdirSync(repo), before);
});

void test("turns off an enabled rule inherited through extends", (context) => {
  const { repo } = repoFixture(fixture(context), {
    ".oxlintrc.json": '{ "extends": ["./lint/base.jsonc"] }',
    "lint/base.jsonc":
      '{ "categories": { "correctness": "off" }, "rules": { "eqeqeq": ["warn", "always"] } }',
    "file.js": "export const value = 1 == 2;",
  });
  const result = runCommand(process.execPath, [cli, "eslint/eqeqeq", "--pairs", "1"], repo);
  assert.equal(result.status, 0, result.stderr);
  const output = object(parseJson(result.stdout, "timing result"));
  assert.deepEqual(object(output.control).setting, ["warn", "always"]);
  assert.equal(object(output.control).diagnostics, 1);
  assert.equal(object(output.toggled).rules, 0);
  assert.equal(object(output.toggled).diagnostics, 0);
  assert.deepEqual(output.pairedDeltaRangeMs, [
    output.pairedMedianDeltaMs,
    output.pairedMedianDeltaMs,
  ]);
});

void test("rejects tracked changes with a one-line repair", (context) => {
  const { repo } = repoFixture(fixture(context), { ".oxlintrc.json": config, "file.js": "let x;" });
  write(repo, "file.js", "let y;");
  const result = runCommand(process.execPath, [cli, "eqeqeq"], repo);
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr.trim().split("\n").length, 1);
  assert.match(result.stderr, /commit them or use a clean worktree/iu);
});
