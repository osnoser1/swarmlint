import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { runCommandAsync } from "./git.ts";

void test("a glob climbing outside the repository finishes promptly", async () => {
  const folder = mkdtempSync(join(tmpdir(), "swarmready-glob-"));
  try {
    const plugin = fileURLToPath(new URL("../packages/swarmready/src/index.ts", import.meta.url));
    const oxlint = fileURLToPath(new URL("../node_modules/oxlint/bin/oxlint", import.meta.url));
    writeFileSync(join(folder, ".git"), "gitdir: elsewhere");
    writeFileSync(join(folder, "package.json"), '{"name":"app"}');
    writeFileSync(
      join(folder, "fixture.ts"),
      'import.meta.glob("../../../../../../../../../../**/*.ts");',
    );
    writeFileSync(
      join(folder, ".oxlintrc.json"),
      JSON.stringify({
        jsPlugins: [plugin],
        categories: { correctness: "off" },
        rules: { "swarmready/no-relative-package-imports": "error" },
      }),
    );
    const result = await runCommandAsync(
      process.execPath,
      [oxlint, "--format=json", "--threads=1", "fixture.ts"],
      folder,
      5_000,
    );
    assert.equal(result.timedOut, false, "Narrow the glob to the repository root");
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /Keep the glob.*inside the repository root/u);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

for (const [name, file, makeEntry, message] of [
  ["FIFO package.json", "packages/member/package.json", fifo],
  ["FIFO pnpm-workspace.yaml", "pnpm-workspace.yaml", fifo],
  ["unreadable package.json", "packages/member/package.json", unreadable],
  ["directory package.json", "packages/member/package.json", mkdirSync],
  ["directory pnpm-workspace.yaml", "pnpm-workspace.yaml", mkdirSync],
  [
    "symlink package.json",
    "packages/member/package.json",
    linkPackage,
    /Use a public entry point of linked/u,
  ],
  ["symlink root package.json", "package.json", linkPackage, /Use a public entry point of member/u],
  [
    "symlink pnpm-workspace.yaml",
    "pnpm-workspace.yaml",
    linkWorkspace,
    /Use the target package's public entry point/u,
  ],
  ["dangling symlink package.json", "packages/member/package.json", danglingLink],
  ["symlink loop package.json", "packages/member/package.json", loopLink],
] as const) {
  void test(
    name,
    {
      skip: process.platform === "win32" || (makeEntry === unreadable && process.getuid?.() === 0),
    },
    async () => {
      const folder = mkdtempSync(join(tmpdir(), "swarmready-manifest-"));
      try {
        const plugin = fileURLToPath(
          new URL("../packages/swarmready/src/index.ts", import.meta.url),
        );
        const oxlint = fileURLToPath(new URL("../node_modules/oxlint/bin/oxlint", import.meta.url));
        writeFileSync(
          join(folder, ".oxlintrc.json"),
          JSON.stringify({
            jsPlugins: [plugin],
            categories: { correctness: "off" },
            rules: { "swarmready/no-relative-package-imports": "error" },
          }),
        );
        writeFileSync(join(folder, ".git"), "gitdir: elsewhere");
        if (file !== "package.json")
          writeFileSync(join(folder, "package.json"), '{"private":true}');
        mkdirSync(join(folder, "packages/member"), { recursive: true });
        if (file === "pnpm-workspace.yaml")
          writeFileSync(join(folder, "packages/member/package.json"), "{}");
        if (file === "package.json")
          writeFileSync(join(folder, "packages/member/package.json"), '{"name":"member"}');
        await makeEntry(join(folder, file));
        writeFileSync(
          join(folder, "fixture.ts"),
          'import "./packages/member/src/a.ts"; import "./packages/member/src/b.ts";',
        );
        writeFileSync(join(folder, "fixture2.ts"), 'import "./packages/member/src/c.ts";');
        const result = await runCommandAsync(
          process.execPath,
          [oxlint, "--format=json", "--threads=1", "fixture.ts", "fixture2.ts"],
          folder,
          5_000,
        );
        assert.equal(result.timedOut, false, "Oxlint blocked while reading a manifest");
        assert.doesNotMatch(result.stdout + result.stderr, /Error running JS plugin/u);
        assert.equal(result.status, message === undefined ? 0 : 1, result.stdout + result.stderr);
        if (message !== undefined) assert.match(result.stdout, message);
        const lines = result.stderr.trim().split("\n").filter(Boolean);
        const skipped = message === undefined && makeEntry !== danglingLink;
        assert.equal(lines.length, skipped ? 1 : 0, result.stderr);
        if (skipped) {
          assert.ok((lines[0] ?? "").includes(join(folder, file)), result.stderr);
          assert.match(lines[0] ?? "", /(?:replace.*regular file|restore read permissions)/iu);
        }
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    },
  );
}

async function fifo(path: string): Promise<void> {
  const result = await runCommandAsync("mkfifo", [path], dirname(path), 5_000);
  assert.equal(result.status, 0, result.stderr);
}

function unreadable(path: string): void {
  writeFileSync(path, '{"name":"unreadable"}', { mode: 0o000 });
}

function linkPackage(path: string): void {
  writeFileSync(join(dirname(path), "manifest.json"), '{"name":"linked"}');
  symlinkSync("manifest.json", path);
}

function linkWorkspace(path: string): void {
  writeFileSync(join(dirname(path), "workspace.yaml"), "packages:\n  - packages/*\n");
  symlinkSync("workspace.yaml", path);
}

function danglingLink(path: string): void {
  symlinkSync("missing.json", path);
}

function loopLink(path: string): void {
  symlinkSync("package.json", path);
}

void test("skipped manifests do not hide cross-package violations", async () => {
  const folder = mkdtempSync(join(tmpdir(), "swarmready-mixed-"));
  try {
    const plugin = fileURLToPath(new URL("../packages/swarmready/src/index.ts", import.meta.url));
    const oxlint = fileURLToPath(new URL("../node_modules/oxlint/bin/oxlint", import.meta.url));
    writeFileSync(join(folder, ".git"), "gitdir: elsewhere");
    writeFileSync(join(folder, "package.json"), '{"name":"root"}');
    mkdirSync(join(folder, "broken"));
    mkdirSync(join(folder, "broken/package.json"));
    mkdirSync(join(folder, "target"));
    writeFileSync(join(folder, "target/package.json"), '{"name":"target"}');
    writeFileSync(join(folder, "fixture.ts"), 'import "./broken/a"; import "./target/a";');
    writeFileSync(
      join(folder, ".oxlintrc.json"),
      JSON.stringify({
        jsPlugins: [plugin],
        categories: { correctness: "off" },
        rules: { "swarmready/no-relative-package-imports": "error" },
      }),
    );
    const result = await runCommandAsync(
      process.execPath,
      [oxlint, "--format=json", "--threads=1", "fixture.ts"],
      folder,
      5_000,
    );
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /Use a public entry point of target/u);
    assert.equal(result.stderr.trim().split("\n").length, 1);
    assert.ok(result.stderr.includes(join(folder, "broken/package.json")));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
