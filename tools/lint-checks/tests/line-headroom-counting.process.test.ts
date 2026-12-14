import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../line-headroom.ts", import.meta.url));
const oxlint = fileURLToPath(new URL("../../../node_modules/oxlint/bin/oxlint", import.meta.url));

await test("matches Oxlint counting options and configurable exclusions", (t) => {
  const cwd = mkdtempSync(path.join(os.tmpdir(), "headroom-count-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd });
  git("init", "-q");
  writeFileSync(path.join(cwd, "base.ts"), "const base = 1;\n");
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-qm", "base");
  const cases = [
    {
      name: "comments",
      source: 'const a = "//";\n// comment\n/* comment\n more */\nconst b = `/*`; // comment\n\n\n',
      options: { skipComments: true, skipBlankLines: true },
      count: 2,
    },
    {
      name: "block",
      source: "const a = 1;\n/* comment\n\n end */\nconst b = 2;\n",
      options: { skipComments: true },
      count: 2,
    },
    {
      name: "template",
      source: "const a = `${\n// comment\n1\n}`;\nconst b = 2;\n",
      options: { skipComments: true },
      count: 4,
    },
    {
      name: "regex",
      source: "const a = /[/*]/;\nconst b = 2;\nconst c = 3;\n",
      options: { skipComments: true },
      count: 3,
    },
    {
      name: "blanks",
      source: "const a = 1;\n\nconst b = 2;\n\n\n",
      options: { skipBlankLines: true },
      count: 2,
    },
  ];
  for (const item of cases) {
    writeFileSync(path.join(cwd, `${item.name}.ts`), item.source);
    writeFileSync(
      path.join(cwd, ".oxlintrc.json"),
      JSON.stringify({ rules: { "max-lines": ["error", { max: 1, ...item.options }] } }),
    );
    const lint = spawnSync(process.execPath, [oxlint, "--format=json", `${item.name}.ts`], {
      cwd,
      encoding: "utf8",
    });
    const result = JSON.parse(lint.stdout) as { diagnostics: { message: string }[] };
    assert.ok(
      result.diagnostics.some((diagnostic) => diagnostic.message.includes(`(${item.count})`)),
      lint.stdout,
    );
    const advisory = spawnSync(process.execPath, [script, "--base", "HEAD"], {
      cwd,
      encoding: "utf8",
    });
    assert.match(advisory.stderr, new RegExp(`${item.name}\\.ts: .*${item.count}/1 lines`, "u"));
  }
  const excluded = spawnSync(
    process.execPath,
    [script, "--base", "HEAD", "--max", "1", "--exclude", "*.ts"],
    { cwd, encoding: "utf8" },
  );
  assert.equal(excluded.stderr, "");
});

await test("replaces default exclusions with repeatable globs", (t) => {
  const cwd = mkdtempSync(path.join(os.tmpdir(), "headroom-exclude-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd });
  git("init", "-q");
  writeFileSync(path.join(cwd, "base.ts"), "export {};\n");
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-qm", "base");
  mkdirSync(path.join(cwd, "packages/swarmready/dist"), { recursive: true });
  writeFileSync(path.join(cwd, "packages/swarmready/dist/generated.ts"), "export {};\n".repeat(5));
  writeFileSync(path.join(cwd, "first.ts"), "export {};\n".repeat(5));
  writeFileSync(path.join(cwd, "second.ts"), "export {};\n".repeat(5));
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [script, "--base", "HEAD", "--max", "1", ...args], {
      cwd,
      encoding: "utf8",
    }).stderr;
  assert.doesNotMatch(run(), /generated\.ts/u);
  const result = run("--exclude", "first.ts", "--exclude", "second.ts");
  assert.match(result, /generated\.ts/u);
  assert.doesNotMatch(result, /first\.ts|second\.ts/u);
});

await test("normalizes a leading dot slash in exclusion globs", (t) => {
  const cwd = mkdtempSync(path.join(os.tmpdir(), "headroom-dot-exclude-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd });
  git("init", "-q");
  writeFileSync(path.join(cwd, "base.ts"), "export {};\n");
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-qm", "base");
  writeFileSync(path.join(cwd, "sub.ts"), "export {};\n".repeat(2));
  const result = spawnSync(
    process.execPath,
    [script, "--base", "HEAD", "--max", "1", "--exclude", "./sub.ts"],
    { cwd, encoding: "utf8" },
  );
  assert.equal(result.status, 0);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
});

await test("applies inherited and overridden options through direct and printed config", (t) => {
  const cwd = mkdtempSync(path.join(os.tmpdir(), "headroom-override-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd });
  git("init", "-q");
  writeFileSync(path.join(cwd, "base.ts"), "export {};\n");
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-qm", "base");
  writeFileSync(
    path.join(cwd, "inherited.json"),
    JSON.stringify({
      rules: { "eslint/max-lines": ["error", { max: 1, skipComments: true }] },
    }),
  );
  const source = "const x = 1;\n// comment\n\nconst y = 2;\n";
  writeFileSync(path.join(cwd, "base.mts"), source);
  writeFileSync(path.join(cwd, "override.ts"), source);
  for (const fallback of [false, true]) {
    writeFileSync(
      path.join(cwd, ".oxlintrc.json"),
      JSON.stringify({
        extends: ["./inherited.json"],
        ...(fallback ? { categories: { correctness: "off" } } : {}),
        overrides: [
          {
            files: ["override.ts"],
            rules: { "max-lines": ["error", { max: 1, skipBlankLines: true, skipComments: true }] },
          },
        ],
      }),
    );
    for (const [file, count] of [
      ["base.mts", 3],
      ["override.ts", 2],
    ] as const) {
      const lint = spawnSync(process.execPath, [oxlint, "--format=json", file], {
        cwd,
        encoding: "utf8",
      });
      const result = JSON.parse(lint.stdout) as { diagnostics: { message: string }[] };
      assert.ok(
        result.diagnostics.some((entry) => entry.message.includes(`(${count})`)),
        lint.stdout,
      );
      const advisory = spawnSync(process.execPath, [script, "--base", "HEAD"], {
        cwd,
        encoding: "utf8",
      });
      assert.match(
        advisory.stderr,
        new RegExp(`${file.replace(".", "\\.")}: .*${count}/1 lines`, "u"),
      );
    }
  }
});
