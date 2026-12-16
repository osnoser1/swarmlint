import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import {
  atomicWrite,
  envelope,
  fingerprint,
  hostId,
  readOptional,
  requirePlatform,
  reserveReceipt,
  runId,
  sweepReceipts,
  ToolError,
  withMaintenanceLock,
} from "./index.ts";

function temporary(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "runtime-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

void test("schema 1 carries actionable errors and warnings", () => {
  const error = new ToolError("BUSY", "Busy", "Retry");
  assert.deepEqual(envelope("put", null, error, ["warning"]), {
    schema: 1,
    command: "put",
    ok: false,
    data: null,
    warnings: ["warning"],
    error: { code: "BUSY", message: "Busy", nextAction: "Retry" },
  });
  assert.throws(() => requirePlatform("win32"), { code: "UNSUPPORTED_PLATFORM" });
});

void test("run id uses UTC, UUIDv7 variant and host prefix", () => {
  assert.match(
    runId("123456789", 0),
    /^19700101T000000Z-00000000-0000-7...-[89ab]...-.{12}-12345678$/u,
  );
});

void test("an invalid host identity names the command that replaces it", (t) => {
  const root = join(temporary(t), "it's");
  atomicWrite(join(root, "host-id"), "invalid");
  assert.throws(() => hostId(root), {
    code: "INVALID_HOST_ID",
    nextAction:
      "Move it aside to create a new host identity: mv '" +
      root.replace("'", "'\\''") +
      "/host-id' '" +
      root.replace("'", "'\\''") +
      "/host-id.invalid'",
  });
});

void test("no-clobber creation keeps the winner and leaves no temp file", (t) => {
  const dir = temporary(t);
  const path = join(dir, "record");
  assert.equal(atomicWrite(path, "first", "create"), true);
  assert.equal(atomicWrite(path, "second", "create"), false);
  assert.equal(readOptional(path), "first");
  assert.deepEqual(readdirSync(dir), ["record"]);
});

void test("receipts replay, reject other requests and stay reserved in a live owner", async (t) => {
  const dir = temporary(t);
  const lock = <T>(work: () => T) => withMaintenanceLock(join(dir, "lock.sqlite"), work);
  const request = { command: "put", fingerprint: fingerprint("payload") };
  const first = await reserveReceipt(dir, "put/1", request, { lock });
  assert.equal(first.replay, false);
  await assert.rejects(reserveReceipt(dir, "put/1", request, { lock }), {
    code: "EVIDENCE_IN_PROGRESS",
    message: new RegExp("PID " + process.pid + " since", "u"),
  });
  first.complete({ runId: "run" });
  assert.deepEqual(await reserveReceipt(dir, "put/1", request, { lock }), {
    replay: true,
    data: { runId: "run" },
  });
  await assert.rejects(
    reserveReceipt(dir, "put/1", { ...request, fingerprint: fingerprint("other") }, { lock }),
    { code: "EVIDENCE_IDEMPOTENCY_MISMATCH", message: /put\/1/u },
  );
  const abandoned = await reserveReceipt(dir, "put/2", request, { lock });
  if (!abandoned.replay) abandoned.abandon();
  assert.equal((await reserveReceipt(dir, "put/2", request, { lock })).replay, false);
});

void test("the sweep keeps pending and unreadable receipts and drops expired ones", async (t) => {
  const dir = temporary(t);
  const lock = <T>(work: () => T) => withMaintenanceLock(join(dir, "lock.sqlite"), work);
  const request = { command: "pin", fingerprint: fingerprint("pin") };
  const done = await reserveReceipt(dir, "done", request, { lock });
  if (!done.replay) done.complete(null);
  await reserveReceipt(dir, "pending", request, { lock });
  const unreadable = join(dir, fingerprint("unreadable") + ".json");
  writeFileSync(unreadable, "{");
  const future = join(dir, fingerprint("future") + ".json");
  writeFileSync(future, JSON.stringify({ version: 2 }));
  await assert.rejects(reserveReceipt(dir, "future", request, { lock }), {
    code: "UNSUPPORTED_RECORD",
  });
  await assert.rejects(reserveReceipt(dir, "unreadable", request, { lock }), {
    code: "UNREADABLE_RECORD",
  });
  const leftover = join(dir, ".x.json.00000000-0000-0000-0000-000000000000.tmp");
  writeFileSync(leftover, "");
  utimesSync(leftover, 0, 0);
  const now = Date.now() + 7 * 86400000;
  const early = sweepReceipts(dir, { now: now - 60000 });
  assert.equal(early.removed, 0);
  assert.deepEqual(early.unreadable.toSorted(), [future, unreadable].sort());
  assert.equal(sweepReceipts(dir, { now }).removed, 1);
  assert.deepEqual(
    readdirSync(dir).filter((name) => name.endsWith(".json")).length,
    3,
    "pending, unreadable and future receipts remain",
  );
  assert.ok(!readdirSync(dir).some((name) => name.endsWith(".tmp")));
});
