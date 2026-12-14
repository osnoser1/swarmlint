import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { runCommand } from "./git.ts";

await test("exempts only pinned stripped workspace development dependencies", (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "swarmready-workspace-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (file: string, body: string) => writeFileSync(path.join(root, file), body);
  const git = (...args: string[]) => {
    const result = runCommand("git", args, root);
    assert.equal(result.status, 0, result.stderr);
  };
  const check = () =>
    runCommand(process.execPath, ["tools/release-fragments.ts", "--base", "HEAD"], root);
  mkdirSync(path.join(root, "tools"));
  for (const file of [
    "release-fragments.ts",
    "release-fragment-parser.ts",
    "release-inputs.ts",
    "package-assets.ts",
    "git.ts",
    "diagnostic.ts",
  ])
    cpSync(new URL(file, import.meta.url), path.join(root, "tools", file));
  symlinkSync(
    fileURLToPath(new URL("../node_modules", import.meta.url)),
    path.join(root, "node_modules"),
    "dir",
  );
  mkdirSync(path.join(root, "packages/swarmready"), { recursive: true });
  write("package.json", '{"type":"module"}\n');
  write("CHANGELOG.md", "# Changelog\n");
  const manifest = "packages/swarmready/package.json";
  const pkg = {
    version: "0.2.1",
    devDependencies: { tool: "1.0.0" },
    dependencies: { runtime: "1.0.0" },
    peerDependencies: { peer: "1.0.0" },
    files: ["dist/"],
    exports: { ".": "./dist/index.js" },
    bin: { app: "./dist/cli.js" },
  };
  const lock = (version: string, shared = "sha512-shared") =>
    `lockfileVersion: '9.0'\nimporters:\n  .: {}\n  packages/swarmready:\n    dependencies:\n      runtime: {specifier: 1.0.0, version: 1.0.0}\n    devDependencies:\n      tool: {specifier: ${version}, version: ${version}}\npackages:\n  tool@${version}: {resolution: {integrity: sha512-tool}}\n  runtime@1.0.0: {resolution: {integrity: sha512-runtime}}\n  shared@1.0.0: {resolution: {integrity: ${shared}}}\nsnapshots:\n  tool@${version}: {dependencies: {shared: 1.0.0}}\n  runtime@1.0.0: {dependencies: {shared: 1.0.0}}\n  shared@1.0.0: {}\n`;
  write(manifest, JSON.stringify(pkg));
  write("pnpm-lock.yaml", lock("1.0.0"));
  git("init", "-qb", "main");
  git("config", "user.email", "fixture@localhost");
  git("config", "user.name", "Fixture");
  git("add", ".");
  git("commit", "-qm", "Fixture");
  write(manifest, JSON.stringify({ ...pkg, devDependencies: { tool: "1.1.0" } }));
  write("pnpm-lock.yaml", lock("1.1.0"));
  const allowed = check();
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.equal(allowed.stderr, "");
  for (const [field, value] of Object.entries({
    dependencies: { runtime: "2.0.0" },
    peerDependencies: { peer: "2.0.0" },
    files: ["other/"],
    exports: { ".": "./other.js" },
    bin: { app: "./other.js" },
    version: "0.2.2",
    devDependencies: { tool: "^1.1.0" },
  })) {
    write(manifest, JSON.stringify({ ...pkg, [field]: value }));
    const result = check();
    assert.equal(result.status, 2, field);
    assert.match(
      result.stderr,
      field === "version" ? /release/u : /missing change fragment/u,
      field,
    );
  }
  write(manifest, JSON.stringify(pkg));
  write("pnpm-lock.yaml", lock("1.0.0", "sha512-changed"));
  assert.match(check().stderr, /missing change fragment/u);
});
