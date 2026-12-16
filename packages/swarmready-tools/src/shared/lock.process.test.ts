import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";

import { withMaintenanceLock } from "./lock.ts";
import { currentOwner } from "./process.ts";

function temporary(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "tools-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

void test("concurrent first use returns a single private identity", async (t) => {
  const root = temporary(t);
  const source = 'import {hostId} from "./ids.ts"; console.log(hostId(process.argv[1]))';
  const children = await Promise.all(
    Array.from({ length: 8 }, () =>
      promisify(execFile)(process.execPath, ["--input-type=module", "-e", source, root], {
        cwd: import.meta.dirname,
      }),
    ),
  );
  const ids = new Set(children.map((child) => child.stdout.trim()));
  assert.equal(ids.size, 1);
  assert.match([...ids].join(""), /^[a-f0-9]{32}$/u);
  assert.equal(statSync(join(root, "host-id")).mode & 0o777, 0o600);
});

void test("the lock names its live holder and recovers after SIGKILL", async (t) => {
  const path = join(temporary(t), "lock.sqlite");
  const source = `import {withMaintenanceLock} from "./lock.ts";
 await withMaintenanceLock(process.argv[1],async()=>{
 console.log("ready");
 for await(const chunk of process.stdin) break;
 });`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", source, path], {
    cwd: import.meta.dirname,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const exited = once(child, "exit");
  t.after(() => {
    child.kill("SIGKILL");
  });
  const ready = await Promise.race([once(child.stdout, "data"), exited]);
  assert.equal(String(ready[0]).trim(), "ready");
  const busy = await withMaintenanceLock(path, () => assert.fail("entered"), { waitMs: 0 }).then(
    () => assert.fail("acquired"),
    (error: unknown) => error as { code: string; message: string; nextAction: string },
  );
  assert.equal(busy.code, "LOCK_BUSY");
  assert.ok(busy.message.includes(path), busy.message);
  assert.ok(busy.message.includes("PID " + child.pid), busy.message);
  assert.match(busy.nextAction, new RegExp("ps -p " + child.pid + "\\.$", "u"));
  child.kill("SIGKILL");
  await exited;
  assert.ok(existsSync(path + ".owner.json"), "SIGKILL leaves the owner record behind");
  assert.equal(await withMaintenanceLock(path, () => 42), 42);
  assert.ok(!existsSync(path + ".owner.json"));
});

void test("an orphan owner record whose PID is alive again does not block the lock", async (t) => {
  const path = join(temporary(t), "lock.sqlite");
  // The record names this live process, as after PID reuse in a fresh container.
  writeFileSync(path + ".owner.json", JSON.stringify({ version: 1, ...currentOwner() }));
  assert.equal(await withMaintenanceLock(path, () => 42, { waitMs: 0 }), 42);
  assert.ok(!existsSync(path + ".owner.json"));
});
