import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { runCommandAsync } from "./git.ts";

for (const [name, file, makeEntry] of [
  ["FIFO package.json", "packages/member/package.json", fifo],
  ["FIFO pnpm-workspace.yaml", "pnpm-workspace.yaml", fifo],
  ["unreadable package.json", "packages/member/package.json", unreadable],
  ["directory package.json", "packages/member/package.json", mkdirSync],
  ["directory pnpm-workspace.yaml", "pnpm-workspace.yaml", mkdirSync],
  ["symlink package.json", "packages/member/package.json", symlink],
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
        writeFileSync(join(folder, "package.json"), '{"private":true}');
        mkdirSync(join(folder, "packages/member"), { recursive: true });
        if (file === "pnpm-workspace.yaml")
          writeFileSync(join(folder, "packages/member/package.json"), "{}");
        await makeEntry(join(folder, file));
        writeFileSync(join(folder, "fixture.ts"), 'import "./packages/member/src/a.ts";');
        const result = await runCommandAsync(
          process.execPath,
          [oxlint, "--format=json", "--threads=1", "fixture.ts"],
          folder,
          5_000,
        );
        assert.equal(result.timedOut, false, "Oxlint blocked while reading a manifest");
        assert.doesNotMatch(result.stdout + result.stderr, /Error running JS plugin/u);
        assert.equal(result.status, 0, result.stdout + result.stderr);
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

function symlink(path: string): void {
  const target = join(dirname(path), "manifest.json");
  writeFileSync(target, '{"name":"linked"}');
  symlinkSync(target, path);
}
