import { existsSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

import {
  atomicWrite,
  fingerprint,
  gitContext,
  hostId,
  ownerAlive,
  currentOwner,
  reserveReceipt,
  runId,
  sweepReceipts,
  sweepTemporaries,
  ToolError,
  withMaintenanceLock,
} from "./src/shared/index.ts";

// Modes: <root> exercises the runtime; contend <lock> expects LOCK_BUSY;
// hold <lock> <ready> <release> keeps the lock until <release> exists.
const [mode = "", lock = "", ready = "", release = ""] = process.argv.slice(2);
if (mode === "contend") {
  try {
    await withMaintenanceLock(lock, () => undefined, { waitMs: 0 });
    throw new Error("Acquired " + lock + "; start a holder first.");
  } catch (error) {
    if (!(error instanceof ToolError) || error.code !== "LOCK_BUSY") throw error;
    console.log(error.message);
  }
} else if (mode === "hold") {
  await withMaintenanceLock(lock, async () => {
    writeFileSync(ready, String(process.pid));
    for (let waited = 0; !existsSync(release); waited += 10) {
      if (waited > 30000) throw new Error("Create " + release + " to release the lock.");
      await delay(10);
    }
  });
} else {
  const root = mode;
  if (root === "") throw new Error("Pass an empty temporary directory.");
  const id = hostId(root);
  atomicWrite(root + "/status.json", "{}");
  if (
    id !== hostId(root) ||
    runId(id).length !== 62 ||
    gitContext(".").head.length === 0 ||
    !ownerAlive(currentOwner()) ||
    sweepTemporaries(root) !== 0
  )
    throw new Error("Check native host identity, process tokens and Git metadata.");
  const dir = root + "/receipts";
  const request = { command: "put", fingerprint: fingerprint("request") };
  const options = {
    lock: <T>(work: () => T) => withMaintenanceLock(root + "/lock.sqlite", work),
  };
  const first = await reserveReceipt(dir, "key", request, options);
  if (first.replay) throw new Error("Check native receipt reservation.");
  first.plan({ runId: "run" });
  first.complete("ok");
  const second = await reserveReceipt(dir, "key", request, options);
  const swept = sweepReceipts(dir);
  if (!second.replay || second.data !== "ok" || swept.removed !== 0 || swept.unreadable.length > 0)
    throw new Error("Check native receipt persistence.");
}
