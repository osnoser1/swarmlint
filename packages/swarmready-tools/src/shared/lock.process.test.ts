import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";

import { withMaintenanceLock } from "./lock.ts";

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

for (const backend of ["sqlite", "file"] as const) {
  void test(backend + " excludes contenders and recovers after SIGKILL", async (t) => {
    const path = join(temporary(t), "lock.sqlite");
    const source = `import {withMaintenanceLock} from "./lock.ts";
 await withMaintenanceLock(process.argv[1],async()=>{
 console.log("ready");
 for await(const chunk of process.stdin) break;
 },{backend:process.argv[2]});`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", source, path, backend], {
      cwd: import.meta.dirname,
      stdio: ["pipe", "pipe", "inherit"],
    });
    const exited = once(child, "exit");
    t.after(() => {
      child.kill("SIGKILL");
    });
    const ready = await Promise.race([once(child.stdout, "data"), exited]);
    assert.equal(String(ready[0]).trim(), "ready");
    for (const other of ["sqlite", "file"] as const) {
      await assert.rejects(
        withMaintenanceLock(path, () => assert.fail("entered"), { backend: other, waitMs: 0 }),
        { code: "LOCK_BUSY" },
      );
    }
    child.kill("SIGKILL");
    await exited;
    assert.equal(await withMaintenanceLock(path, () => 42, { backend }), 42);
  });
}
