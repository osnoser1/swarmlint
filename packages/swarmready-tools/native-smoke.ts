import assert from "node:assert/strict";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runCommand } from "../../tools/git.ts";

const dir = mkdtempSync(join(tmpdir(), "native-"));
function run(command: string, args: string[]) {
  const result = runCommand(command, args, import.meta.dirname);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.stdout;
}
try {
  const bin = join(dir, "swarmready");
  const probe = join(dir, "probe");
  run("scriptc", ["build", "native-probe.ts", "--node-islands", "off", "-o", probe]);
  run(probe, [join(dir, "store")]);
  run("scriptc", ["build", "src/cli.ts", "--node-islands", "off", "-o", bin]);
  symlinkSync(bin, bin + "-evidence");
  assert.deepEqual(
    JSON.parse(run(bin, ["schema"])),
    JSON.parse(run(process.execPath, ["src/cli.ts", "schema"])),
  );
  assert.deepEqual(
    JSON.parse(run(bin + "-evidence", ["--help", "--json"])),
    JSON.parse(run(process.execPath, ["src/cli.ts", "evidence", "--help", "--json"])),
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
