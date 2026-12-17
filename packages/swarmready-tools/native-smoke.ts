import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { runCommand, runCommandAsync } from "../../tools/git.ts";
import { evidenceSmoke } from "./evidence-smoke.ts";

const cwd = import.meta.dirname;
const dir = mkdtempSync(join(tmpdir(), "native-"));
function run(command: string, args: string[], status = 0) {
  const result = runCommand(command, args, cwd);
  assert.equal(result.status, status, command + " " + args.join(" ") + "\n" + result.stderr);
  return result;
}
async function holderPid(path: string, held: Promise<{ stderr: string }>) {
  const deadline = performance.now() + 30000;
  const exited = held.then((result) => result.stderr.trim().replace(/\s+/gu, " "));
  while (performance.now() < deadline) {
    // The holder creates the file before its write becomes visible.
    if (existsSync(path)) {
      const pid = readFileSync(path, "utf8").trim();
      if (/^[1-9]\d*$/u.test(pid) && Number(pid) <= 2147483647) return pid;
    }
    const error = await Promise.race([delay(10), exited]);
    if (error !== undefined)
      throw new Error("Lock holder exited before writing a valid PID to " + path + ". " + error);
  }
  throw new Error("Timed out waiting for the lock holder to write a valid PID to " + path + ".");
}

try {
  const bin = join(dir, "swarmready");
  const probe = join(dir, "probe");
  const native = ["--node-islands", "off"];
  run("scriptc", ["build", "native-probe.ts", ...native, "-o", probe]);
  run(probe, [join(dir, "store")]);
  run("scriptc", ["build", "src/cli.ts", ...native, "-o", bin]);
  symlinkSync(bin, bin + "-evidence");
  for (const [args, status] of [
    [["schema"], 0],
    [["evidence", "put", "--json"], 2],
    [["evidence", "put"], 2],
    [["unknown"], 2],
  ] as const) {
    const actual = run(bin, [...args], status);
    const expected = run(process.execPath, ["src/cli.ts", ...args], status);
    assert.deepEqual([actual.stdout, actual.stderr], [expected.stdout, expected.stderr]);
  }
  assert.equal(
    run(bin + "-evidence", ["--help", "--json"]).stdout,
    run(process.execPath, ["src/cli.ts", "evidence", "--help", "--json"]).stdout,
  );
  evidenceSmoke(bin, dir);
  // Each runtime must report the other's live lock holder.
  const lock = join(dir, "lock.sqlite");
  const node = [process.execPath, "native-probe.ts"];
  for (const [holder, contender] of [
    [node, [probe]],
    [[probe], node],
  ]) {
    const ready = join(dir, "ready");
    const release = join(dir, "release");
    rmSync(ready, { force: true });
    rmSync(release, { force: true });
    const [command = "", ...prefix] = holder ?? [];
    const held = runCommandAsync(command, [...prefix, "hold", lock, ready, release], cwd, {
      timeout: 60000,
    });
    const pid = await holderPid(ready, held);
    const [other = "", ...otherPrefix] = contender ?? [];
    assert.match(
      run(other, [...otherPrefix, "contend", lock]).stdout,
      new RegExp("PID " + pid + " "),
    );
    writeFileSync(release, "");
    assert.equal((await held).status, 0);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
