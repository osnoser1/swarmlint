import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { runCommand } from "../../../../tools/git.ts";

void test("rejects invalid option shapes", () => {
  const folder = mkdtempSync(join(tmpdir(), "emulation-options-"));
  const plugin = fileURLToPath(new URL("../index.ts", import.meta.url));
  const oxlint = fileURLToPath(
    new URL("../../../../node_modules/oxlint/bin/oxlint", import.meta.url),
  );
  try {
    const fixture = join(folder, "fixture.ts");
    const config = join(folder, "config.json");
    writeFileSync(fixture, "session.send('Emulation.setTouchEmulationEnabled');");
    for (const options of [
      { methods: "Emulation.custom" },
      { methods: [1] },
      { methods: ["duplicate", "duplicate"] },
      { allowedFiles: "restore.ts" },
      { allowedFunctions: [42] },
      { method: ["Emulation.custom"] },
    ]) {
      writeFileSync(
        config,
        JSON.stringify({
          jsPlugins: [plugin],
          rules: { "swarmready/no-shared-target-emulation": ["error", options] },
        }),
      );
      const result = runCommand(process.execPath, [oxlint, "--config", config, fixture], folder);
      assert.equal(result.status, 1, JSON.stringify(options));
      assert.match(result.stdout + result.stderr, /Options validation failed/iu);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
