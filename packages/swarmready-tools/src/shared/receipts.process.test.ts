import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";

import { withMaintenanceLock } from "./lock.ts";
import { fingerprint, reserveReceipt } from "./receipts.ts";

const request = { command: "put", fingerprint: "f".repeat(64) };

void test("concurrent reservations of one key admit one owner until it dies", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "receipts-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lock = <T>(work: () => T) => withMaintenanceLock(join(dir, "lock.sqlite"), work);
  // The winner plans an effect and keeps its reservation until stdin closes.
  const source = `import {reserveReceipt, withMaintenanceLock} from "./index.ts";
const dir = process.argv[1];
try {
  const reserved = await reserveReceipt(dir, "key", ${JSON.stringify(request)}, {
    lock: (work) => withMaintenanceLock(dir + "/lock.sqlite", work),
  });
  reserved.plan({ runId: "planned" });
  console.log("reserved");
  for await (const chunk of process.stdin) break;
} catch (error) {
  console.log(error.code);
}`;
  const children = Array.from({ length: 6 }, () =>
    spawn(process.execPath, ["--input-type=module", "-e", source, dir], {
      cwd: import.meta.dirname,
      stdio: ["pipe", "pipe", "inherit"],
    }),
  );
  const exits = children.map((child) => once(child, "exit"));
  t.after(() => {
    for (const child of children) child.kill("SIGKILL");
  });
  const outcomes = await Promise.all(
    children.map(async (child) => {
      const [line] = (await once(createInterface({ input: child.stdout }), "line")) as [string];
      return line;
    }),
  );
  assert.deepEqual(outcomes.toSorted(), [
    ...Array.from({ length: 5 }, () => "EVIDENCE_IN_PROGRESS"),
    "reserved",
  ]);
  for (const child of children) child.stdin.end();
  await Promise.all(exits);

  const recovered: unknown[] = [];
  const retry = await reserveReceipt(dir, "key", request, {
    lock,
    recover: (effects) => {
      recovered.push(effects);
      return undefined;
    },
  });
  assert.deepEqual(recovered, [{ runId: "planned" }]);
  assert.equal(retry.replay, false);
  retry.plan({ runId: "applied" });

  // A dead owner whose effects were applied completes and replays.
  const child = spawn(process.execPath, ["-e", ""]);
  await once(child, "exit");
  const path = join(dir, fingerprint("key") + ".json");
  const record = JSON.parse(readFileSync(path, "utf8")) as { owner: { pid: number } };
  record.owner.pid = child.pid ?? 0;
  writeFileSync(path, JSON.stringify(record));
  const replay = await reserveReceipt(dir, "key", request, {
    lock,
    recover: (effects) => ({ data: effects }),
  });
  assert.deepEqual(replay, { replay: true, data: { runId: "applied" } });
  assert.deepEqual(await reserveReceipt(dir, "key", request, { lock }), replay);
});
