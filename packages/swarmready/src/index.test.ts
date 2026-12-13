import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

void test("names a file whose default export is missing or not a rule", async () => {
  const plugins = fileURLToPath(new URL(import.meta.resolve("@oxlint/plugins")));
  for (const source of ["export const helper = 1;", "export default { create: 1 };"]) {
    const folder = mkdtempSync(join(tmpdir(), "swarmready-discovery-"));
    try {
      const entry = join(folder, "index.ts");
      mkdirSync(join(folder, "rules"));
      cpSync(new URL("./index.ts", import.meta.url), entry);
      mkdirSync(join(folder, "node_modules", "@oxlint", "plugins"), { recursive: true });
      cpSync(plugins, join(folder, "node_modules", "@oxlint", "plugins", "index.js"));
      writeFileSync(
        join(folder, "node_modules", "@oxlint", "plugins", "package.json"),
        JSON.stringify({ type: "module", exports: "./index.js" }),
      );
      writeFileSync(join(folder, "rules", "helper.ts"), source);
      await assert.rejects(import(pathToFileURL(entry).href), {
        message: `${join(folder, "rules", "helper.ts")}: expected a default-exported rule; move helpers outside src/rules/.`,
      });
    } finally {
      rmSync(folder, { force: true, recursive: true });
    }
  }
});
