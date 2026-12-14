import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import { repositoryRoot, runCommand } from "../git.ts";
import { git } from "./git.ts";
import { inventory } from "./inventory.ts";
import { fixture, repoFixture, write } from "./test-fixture.ts";

void test("excludes fixture configs from enabled rules", (context) => {
  const dir = fixture(context);
  const { repo } = repoFixture(dir, {
    ".oxlintrc.json": '{"rules":{"no-console":"error"}}',
    "packages/fixtures/.oxlintrc.json": '{"rules":{"no-debugger":"error"}}',
  });
  const repos = write(dir, "repos.txt", repo);
  const script = path.join(repositoryRoot(), "tools/research/inventory.ts");
  const result = runCommand(process.execPath, [script, "--repos", repos], dir);
  assert.equal(result.status, 0);
  const entry = (JSON.parse(result.stdout) as ReturnType<typeof inventory>).repositories[0];
  assert.ok(entry);
  assert.deepEqual(entry.enabledRules, ["eslint/no-console"]);
  assert.deepEqual(entry.excludedFixtureConfigs, ["packages/fixtures/.oxlintrc.json"]);
  assert.match(result.stderr, /Excluded fixture config.*packages\/fixtures\/\.oxlintrc\.json/u);
});

void test("inventories the remote default commit while leaving dirty files alone", (context) => {
  const dir = fixture(context);
  const { repo, commit } = repoFixture(dir, {
    ".oxlintrc.json": JSON.stringify({
      rules: { "eslint/max-params": ["error", { max: 4 }], "eslint/no-console": "off" },
      overrides: [{ files: ["test.ts"], rules: { "typescript/no-explicit-any": "warn" } }],
      jsPlugins: [{ name: "fixtures", specifier: "./plugin.mjs" }],
    }),
    "plugin.mjs":
      'export default { rules: { "named-rule": { create() { return {}; } }, second: secondRule } };',
    "tsconfig.base.json": '{ "compilerOptions": { "strict": true, }, // keep strict\n }',
    "package.json": '{"name":"fixture"}',
    "test.ts": [
      'const data = "// eslint-disable-next-line";',
      "// eslint-disable-next-line eslint/no-console -- CLI output",
      "// oxlint-disable-next-line eslint/no-console",
      "/* eslint-disable eslint/no-console */",
      "/* oxlint-disable-next-line eslint/no-console -- CLI output */",
      "// @ts-expect-error: bad input fixture",
    ].join("\n"),
  });
  write(repo, ".oxlintrc.json", "{}");
  const repos = write(dir, "repos.txt", "# local consumers\n\ntarget\n");
  const entry = inventory(repos).repositories[0];
  assert.ok(entry);
  const local = entry.lintConfigs[0];
  assert.ok(local);
  assert.deepEqual([entry.commit, entry.ref], [commit, "refs/remotes/origin/trunk"]);
  assert.deepEqual(entry.enabledRules, ["eslint/max-params", "typescript/no-explicit-any"]);
  assert.deepEqual(
    local.rules.map(({ setting, scope }) => ({ setting, scope })),
    [
      { setting: ["error", { max: 4 }], scope: [] },
      { setting: "off", scope: [] },
      { setting: "warn", scope: ["test.ts"] },
    ],
  );
  assert.deepEqual(local.jsPlugins[0]?.rules, ["named-rule", "second"]);
  assert.deepEqual(entry.suppressions, [
    { directive: "eslint-disable-next-line", withReason: 1, withoutReason: 0 },
    { directive: "oxlint-disable-next-line", withReason: 1, withoutReason: 1 },
    { directive: "eslint-disable", withReason: 0, withoutReason: 1 },
    { directive: "@ts-expect-error", withReason: 1, withoutReason: 0 },
  ]);
  assert.deepEqual(entry.tsconfigs[0]?.flags, { strict: true });
  assert.equal(git(repo, "status", "--short"), " M .oxlintrc.json\n");
});

void test("explains how to repair a missing origin/default mapping", (context) => {
  const dir = fixture(context);
  const { repo } = repoFixture(dir, { "test.ts": "export {};" });
  git(repo, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
  const repos = write(dir, "repos.txt", repo);
  assert.match(inventory(repos).errors[0]?.message ?? "", /remote set-head origin --auto/u);
});

void test("reads literal JavaScript settings without evaluating the config or its plugin", (context) => {
  const dir = fixture(context);
  const { repo } = repoFixture(dir, {
    "oxlint.config.ts": `
      throw new Error("Inventory must never evaluate this");
      export default {
        jsPlugins: [{ specifier: './plugin.mjs', name: 'local' }],
        rules: {
          'eslint/max-params': ['error', { max: 4 }],
          'eslint/no-console': 'off',
          ...importedRules,
        },
      };
    `,
    "plugin.mjs":
      "export default definePlugin({ rules: { known: factory(), shorthand, ...generated } });",
  });
  const repos = write(dir, "repos.txt", repo);
  const entry = inventory(repos).repositories[0];
  assert.ok(entry);
  const config = entry.lintConfigs[0];
  assert.ok(config);
  assert.deepEqual(entry.enabledRules, ["eslint/max-params"]);
  assert.deepEqual(config.rules[0]?.setting, ["error", { max: 4 }]);
  assert.deepEqual(config.jsPlugins[0]?.rules, ["known", "shorthand"]);
  assert.match(config.action ?? "", /Inspect this config/u);
});

void test("recognizes Oxlint severities, built-in aliases, and the unused-directive check", (context) => {
  const dir = fixture(context);
  const { repo } = repoFixture(dir, {
    ".oxlintrc.json": JSON.stringify({
      options: { reportUnusedDisableDirectives: "deny" },
      rules: {
        "no-console": "deny",
        "@typescript-eslint/no-explicit-any": "error",
        "typescript/no-floating-promises": ["deny"],
        "@eslint/no-debugger": 2,
        "@n/no-process-env": [1],
        "eslint/no-alert": "allow",
      },
    }),
  });
  const repos = write(dir, "repos.txt", repo);
  assert.deepEqual(inventory(repos).repositories[0]?.enabledRules, [
    "eslint/no-console",
    "eslint/no-debugger",
    "node/no-process-env",
    "oxlint/report-unused-disable-directives",
    "typescript/no-explicit-any",
    "typescript/no-floating-promises",
  ]);
});

void test("retains other repositories when one config is malformed", (context) => {
  const dir = fixture(context);
  const good = repoFixture(dir, { ".oxlintrc.json": '{"rules":{"no-console":"error"}}' });
  const badDir = fixture(context);
  const bad = repoFixture(badDir, { "tsconfig.json": "{invalid" });
  const repos = write(dir, "repos.txt", `${bad.repo}\n${good.repo}\n`);
  const result = inventory(repos);
  assert.equal(result.repositories.length, 1);
  assert.equal(result.repositories[0]?.repo, good.repo);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0]?.message ?? "", /tsconfig\.json/u);
  assert.equal(result.errors[0]?.repo, bad.repo);
});

void test("inventory CLI writes partial output and exits unsuccessfully for a failed repository", (context) => {
  const dir = fixture(context);
  const good = repoFixture(dir, { ".oxlintrc.json": "{}" });
  const bad = repoFixture(fixture(context), { "tsconfig.json": "{invalid" });
  const repos = write(dir, "repos.txt", `${bad.repo}\n${good.repo}\n`);
  const script = path.join(repositoryRoot(), "tools/research/inventory.ts");
  const result = runCommand(process.execPath, [script, "--repos", repos], dir);
  assert.equal(result.status, 1);
  const output = JSON.parse(result.stdout) as {
    repositories: { repo: string }[];
    errors: { repo: string }[];
  };
  assert.equal(output.repositories[0]?.repo, good.repo);
  assert.equal(output.errors[0]?.repo, bad.repo);
  assert.match(result.stderr, /Error in .*tsconfig\.json.*\n$/u);
});

void test("reads only root options and preserves TS override scopes", (context) => {
  const dir = fixture(context);
  const { repo } = repoFixture(dir, {
    "oxlint.config.ts": [
      "const decoy = { rules: { 'no-alert': 'warn' } };",
      "const config = {",
      "  rules: { 'no-console': ['error', { options: { reportUnusedDisableDirectives: 'off' } }] },",
      "  options: { reportUnusedDisableDirectives: 'error' },",
      "  overrides: [",
      "    { files: ['**/*.test.ts'], rules: { 'no-debugger': 'warn' } },",
      "    { files: computedFiles(), rules: { 'no-empty': 'warn' } },",
      "  ],",
      "} satisfies Record<string, unknown>;",
      "export default defineConfig(config);",
    ].join("\n"),
  });
  const result = inventory(write(dir, "repos.txt", repo));
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.repositories[0]?.lintConfigs[0]?.rules, [
    {
      id: "eslint/no-console",
      setting: ["error", { options: { reportUnusedDisableDirectives: "off" } }],
      scope: [],
    },
    { id: "eslint/no-debugger", setting: "warn", scope: ["**/*.test.ts"] },
    { id: "oxlint/report-unused-disable-directives", setting: "error", scope: [] },
  ]);
});

void test("counts comments after regex literals and inside template expressions", (context) => {
  const dir = fixture(context);
  const { repo } = repoFixture(dir, {
    "test.ts": [
      "const pattern = /[`]/u;",
      "// oxlint-disable-next-line no-console -- CLI output",
      "console.log(pattern);",
      "const template = `// @ts-ignore text ${",
      "// @ts-expect-error: intentional assignability test",
      "neverDeclared",
      "}`;",
      "const text = /\\/\\/ oxlint-disable-next-line/u;",
    ].join("\n"),
  });
  assert.deepEqual(inventory(write(dir, "repos.txt", repo)).repositories[0]?.suppressions, [
    { directive: "oxlint-disable-next-line", withReason: 1, withoutReason: 0 },
    { directive: "@ts-expect-error", withReason: 1, withoutReason: 0 },
  ]);
});

void test("expands static array spreads and reports unresolved override scopes", (context) => {
  const dir = fixture(context);
  const { repo } = repoFixture(dir, {
    "eslint.config.js": `const g = ["**/*.test.ts"]; export default { overrides: [
      { files: [...g], rules: { "no-console": "warn" } },
      { files: [...unknownFiles], rules: { "no-alert": "error" } },
    ] };`,
  });
  const config = inventory(write(dir, "repos.txt", repo)).repositories[0]?.lintConfigs[0];
  assert.deepEqual(config?.rules, [
    { id: "eslint/no-console", setting: "warn", scope: ["**/*.test.ts"] },
    { id: "eslint/no-alert", setting: "error", scope: ["<unresolved>"] },
  ]);
  assert.match(config.action ?? "", /unresolved/iu);
});
