import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { runCommand } from "../../../../tools/git.ts";

const reexport = "export * from './leaf';";

void test("keeps package exports separate within one lint run", () => {
  const root = mkdtempSync(join(tmpdir(), "swarmready-exports-"));
  try {
    const plugin = fileURLToPath(new URL("../index.ts", import.meta.url));
    const oxlint = fileURLToPath(
      new URL("../../../../node_modules/oxlint/bin/oxlint", import.meta.url),
    );
    writeFileSync(
      join(root, ".oxlintrc.json"),
      JSON.stringify({
        jsPlugins: [plugin],
        categories: { correctness: "off" },
        rules: { "swarmready/no-internal-barrels": "error" },
      }),
    );
    for (const [name, target] of [
      ["public", "./index.ts"],
      ["internal", "./other.ts"],
    ] as const) {
      const dir = join(root, name);
      mkdirSync(dir);
      writeFileSync(join(dir, "package.json"), JSON.stringify({ exports: target }));
      writeFileSync(join(dir, "index.ts"), reexport);
    }
    const result = runCommand(
      process.execPath,
      [oxlint, "--threads=1", "--format=json", root],
      root,
    );
    assert.equal(result.status, 1, result.stderr);
    const output = JSON.parse(result.stdout) as {
      diagnostics: { filename: string; message: string }[];
    };
    assert.equal(output.diagnostics.length, 1);
    const diagnostic = output.diagnostics[0];
    assert.ok(diagnostic !== undefined);
    assert.match(diagnostic.filename, /internal[/\\]index\.ts$/u);
    assert.match(diagnostic.message, /Import directly from the owning module/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
