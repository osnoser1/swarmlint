import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, symlinkSync, utimesSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { repositoryRoot, runCommand } from "../git.ts";
import { git } from "./git.ts";
import { object, parseJson } from "./io.ts";
import { fixture, repoFixture, write } from "./test-fixture.ts";

const cli = fileURLToPath(new URL("./rule-timing.ts", import.meta.url));
const config = '{ "categories": { "correctness": "off" } }';

void test("measures an isolated toggle with the same tracked files in both configs", (context) => {
  const dir = fixture(context);
  const { repo, commit } = repoFixture(dir, {
    ".oxlintrc.json": '{ "extends": ["./lint/base.jsonc"], "ignorePatterns": ["ignored.js"] }',
    "lint/base.jsonc": config,
    "source file.js": "if (true) {}",
    "ignored.js": "if (true) {}",
    "nested/.oxlintrc.json": '{ "rules": { "no-debugger": "error" } }',
    "nested/file.js": "debugger; try { throw Error(); } catch {}",
  });
  write(repo, "untracked.js", "if (true) {}");
  const before = readdirSync(repo);
  const preload = write(
    dir,
    "check-nested-config.mjs",
    `
    // Oxlint 1.97 also suppresses discovery with -c. Check the flag on both
    // subprocess paths so removing it fails even on this pinned version.
    if (process.argv[1]?.endsWith("/oxlint/bin/oxlint") &&
        (process.argv.includes("files") || process.argv.includes("-f")) &&
        !process.argv.includes("--disable-nested-config")) {
      throw new Error("Expected --disable-nested-config");
    }
  `,
  );
  const result = spawnSync(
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
    { cwd: repo, encoding: "utf8", env: { ...process.env, NODE_OPTIONS: `--import="${preload}"` } },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout.trim().split("\n").length, 1);
  const output = object(parseJson(result.stdout, "timing result"));
  assert.equal(output.sha, commit);
  const toolRoot = repositoryRoot();
  assert.equal(output.toolSha, git(toolRoot, "rev-parse", "HEAD").trim());
  assert.equal(
    output.toolDirty,
    git(toolRoot, "status", "--porcelain=v1", "--untracked-files=no") !== "",
  );
  assert.equal(typeof output.command, "string");
  assert.ok(String(output.command).includes("'<measured-checkout>'"));
  assert.ok(!String(output.command).includes(repo));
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

const preset = "packages/swarmready/presets/node-cli.json";
const plugin = "packages/swarmready/dist/index.js";
const pluginFiles = {
  [preset]: JSON.stringify({
    categories: { correctness: "off" },
    jsPlugins: ["../dist/index.js"],
    rules: { "local/example": "error" },
  }),
  "packages/swarmready/src/index.ts": "export {}",
  "file.js": "debugger;",
};
const pluginCode = `
  export default {
    meta: { name: "local" },
    rules: { example: {
      create(context) {
        return { DebuggerStatement(node) { context.report({ node, message: "Remove debugger." }); } };
      }
    } }
  };
`;

void test("measures a built preset and turns off a JS plugin rule omitted by --print-config", (context) => {
  const { repo } = repoFixture(fixture(context), {
    ...pluginFiles,
    "lint/additional.json": config,
    "packages/swarmready/presets/strict.json": '{"extends":["../../../lint/additional.json"]}',
  });
  write(repo, plugin, pluginCode);
  const result = runCommand(
    process.execPath,
    [cli, "local/example", "--preset", "node-cli", "--preset", "strict", "--pairs", "1"],
    repo,
  );
  assert.equal(result.status, 0, result.stderr);
  const output = object(parseJson(result.stdout, "timing result"));
  assert.deepEqual(output.config, ["node-cli", "strict"]);
  assert.equal(object(output.control).rules, 1);
  assert.equal(object(output.control).diagnostics, 1);
  assert.equal(object(output.toggled).setting, "allow");
  assert.equal(object(output.toggled).rules, 0);
  assert.equal(object(output.toggled).diagnostics, 0);
});

void test("names pnpm build for both a missing and a stale plugin", (context) => {
  const { repo } = repoFixture(fixture(context), pluginFiles);
  const args = [cli, "local/example", "--preset", "node-cli", "--pairs", "1"];
  expectRejection(repo, args, /build is missing.*pnpm build/u);
  const built = write(repo, plugin, pluginCode);
  utimesSync(built, 1, 1);
  expectRejection(repo, args, /build is stale.*pnpm build/u);
});

void test("rejects unsupported toggles and removes temporary configs", (context) => {
  const { repo } = repoFixture(fixture(context), {
    ".oxlintrc.json": JSON.stringify({
      categories: { correctness: "off" },
      rules: { "no-empty": "error" },
      overrides: [{ files: ["file.js"], rules: { eqeqeq: "warn" } }],
    }),
    "file.js": "if (true) {}",
  });
  expectRejection(repo, [cli, "eqeqeq"], /choose a control config without overrides/iu);
  expectRejection(repo, [cli, "no-empty", "--options", "{}"], /omit --options to toggle it off/iu);
  expectRejection(repo, [cli, "typescript/no-misused-promises", "--pairs", "1"], /typeAware/u);
});

void test(
  "cleans configs after SIGINT, SIGTERM, and SIGHUP",
  { skip: process.platform === "win32", timeout: 15_000 },
  async (context) => {
    const { repo } = repoFixture(fixture(context), {
      ".oxlintrc.json": '{ "jsPlugins": ["./plugin.mjs"] }',
      "plugin.mjs": `${pluginCode}
      if (process.argv.includes("-f") && !process.env.SWARMREADY_TEST_TIMING_INSPECT) {
        process.kill(process.ppid, process.env.SWARMREADY_TEST_TIMING_SIGNAL);
      }
      if (process.argv.includes("--debug") && process.env.SWARMREADY_TEST_TIMING_INSPECT) {
        process.kill(-process.ppid, process.env.SWARMREADY_TEST_TIMING_SIGNAL);
      }
    `,
      "file.js": "debugger;",
    });
    const before = readdirSync(repo);
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
      const result = spawnSync(process.execPath, [cli, "local/example", "--pairs", "1"], {
        cwd: repo,
        env: { ...process.env, SWARMREADY_TEST_TIMING_SIGNAL: signal },
        encoding: "utf8",
        timeout: 10_000,
      });
      assert.equal(result.signal, signal, result.stderr);
      assert.deepEqual(readdirSync(repo), before);
    }

    const interrupted = spawn(process.execPath, [cli, "local/example", "--pairs", "1"], {
      cwd: repo,
      detached: true,
      env: {
        ...process.env,
        SWARMREADY_TEST_TIMING_SIGNAL: "SIGINT",
        SWARMREADY_TEST_TIMING_INSPECT: "1",
      },
      stdio: ["ignore", "ignore", "pipe"],
    });
    context.after(() => {
      if (interrupted.exitCode === null && interrupted.signalCode === null) {
        interrupted.kill("SIGKILL");
      }
    });
    let stderr = "";
    interrupted.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    const signal = await new Promise<NodeJS.Signals | null>((resolve, reject) => {
      interrupted.once("error", reject);
      interrupted.once("close", (_code, signal) => resolve(signal));
    });
    assert.equal(signal, "SIGINT", stderr);
    assert.equal(stderr, "");
    assert.deepEqual(readdirSync(repo), before);
  },
);

void test(
  "keeps the explicit scope for 2,000 files, symlinks, and a force-added ignored file",
  { skip: process.platform === "win32" },
  (context) => {
    const files = Object.fromEntries(
      Array.from({ length: 2_000 }, (_, index) => [
        `src/${"long-file-name-".repeat(4)}${index}.js`,
        "debugger;",
      ]),
    );
    const { repo } = repoFixture(fixture(context), {
      ".oxlintrc.json": config,
      ".gitignore": "dist/\n",
      "tools/skill/run.mjs": "debugger;",
      ...files,
    });
    mkdirSync(`${repo}/.claude/skills`, { recursive: true });
    symlinkSync("long-file-name-".repeat(4) + "0.js", `${repo}/src/alias.js`);
    symlinkSync("../../tools/skill", `${repo}/.claude/skills/skill`);
    write(repo, "dist/vendor.js", "debugger;");
    git(repo, "add", "-f", "--", "src/alias.js", ".claude/skills/skill", "dist/vendor.js");
    git(
      repo,
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "-m",
      "Add links and vendor fixture",
    );

    const result = runCommand(process.execPath, [cli, "eslint/no-debugger", "--pairs", "1"], repo);
    assert.equal(result.status, 0, result.stderr);
    const output = object(parseJson(result.stdout, "timing result"));
    assert.equal(output.files, 2_002);
    assert.equal(object(output.toggled).diagnostics, 2_002);
  },
);

function expectRejection(repo: string, args: string[], message: RegExp): void {
  const before = readdirSync(repo);
  const result = runCommand(process.execPath, args, repo);
  assert.equal(result.status, 2, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr.trim().split("\n").length, 1);
  assert.match(result.stderr, message);
  assert.deepEqual(readdirSync(repo), before);
}

void test("serializes absolute config and subdirectory arguments as portable paths", (context) => {
  const { repo } = repoFixture(fixture(context), {
    "lint/base.jsonc": config,
    "src/item/file.js": "debugger;",
  });
  const result = runCommand(
    process.execPath,
    [
      cli,
      "no-debugger",
      "--dir",
      `${repo}/src/item`,
      "--config",
      `${repo}/lint/base.jsonc`,
      "--pairs",
      "1",
    ],
    repositoryRoot(),
  );
  assert.equal(result.status, 0, result.stderr);
  const output = object(parseJson(result.stdout, "timing result"));
  assert.equal(output.config, "lint/base.jsonc");
  assert.match(String(output.command), /'--config' '\.\.\/\.\.\/lint\/base\.jsonc'/u);
  assert.match(String(output.command), /'--dir' '<measured-checkout>\/src\/item'/u);
  assert.ok(!String(output.command).includes(repo));
});
