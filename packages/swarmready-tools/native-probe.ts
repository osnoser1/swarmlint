import { Buffer } from "node:buffer";
import { existsSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

import {
  composePolicies,
  createCoreSensitivityPolicy,
  createSensitivityPolicy,
} from "./src/evidence/guard/index.ts";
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

// Check the sensitivity guard with the same tables as the Node tests.
function probeGuard(): void {
  const guard = composePolicies(
    createCoreSensitivityPolicy({ repo: "example", producer: "probe" }),
    createSensitivityPolicy(
      {
        pathRules: [],
        contentRules: [
          { id: "probe.marker", matches: (window) => window.includes("custom marker") },
        ],
      },
      { repo: "example", producer: "probe" },
    ),
  );
  const pathDecision = guard.inspectPath("nested/.env");
  if (
    pathDecision.ok ||
    pathDecision.ruleId !== "path.env" ||
    !pathDecision.nextAction.includes("--allow-sensitive")
  )
    throw new Error("Check native sensitivity path rules and diagnostics.");

  const archive = guard.inspector("archive");
  archive.update(Buffer.from([0xfd, 0x37]));
  archive.update(Buffer.from([0x7a, 0x58, 0x5a, 0x00]));
  const archiveDecision = archive.finish();
  if (archiveDecision.ok || archiveDecision.ruleId !== "content.archive.xz")
    throw new Error("Check native sensitivity magic signatures.");

  const sql = guard.inspector("query");
  sql.update(Buffer.alloc(16 * 1024 - 2, 32));
  sql.update(Buffer.from("INSERT INTO example VALUES (1);"));
  const sqlDecision = sql.finish();
  if (sqlDecision.ok || sqlDecision.ruleId !== "content.sql-insert")
    throw new Error("Check native sensitivity signatures across windows.");

  const marker = guard.inspector("notes");
  marker.update(Buffer.from("custom marker"));
  const markerDecision = marker.finish();
  if (markerDecision.ok || markerDecision.ruleId !== "probe.marker")
    throw new Error("Check native consumer sensitivity rules.");
}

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
  probeGuard();
}
