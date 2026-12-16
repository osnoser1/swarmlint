import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import {
  atomicWrite,
  envelope,
  fingerprint,
  hostId,
  processToken,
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

void test("a handle never writes over a receipt it no longer owns", async (t) => {
  const dir = temporary(t);
  const lock = <T>(work: () => T) => withMaintenanceLock(join(dir, "lock.sqlite"), work);
  const request = { command: "put", fingerprint: fingerprint("payload") };
  const reserved = await reserveReceipt(dir, "key", request, { lock });
  assert.equal(reserved.replay, false);
  // Simulate a recovery that handed the key to another reservation.
  const path = join(dir, fingerprint("key") + ".json");
  const foreign = JSON.stringify({
    ...JSON.parse(readFileSync(path, "utf8")),
    reservation: "other",
  });
  writeFileSync(path, foreign);
  assert.throws(() => reserved.plan({ runId: "run" }), { code: "EVIDENCE_RESERVATION_LOST" });
  assert.throws(() => reserved.complete(null), { code: "EVIDENCE_USAGE" });
  reserved.abandon();
  assert.equal(readFileSync(path, "utf8"), foreign);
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
  // Timestamps must match Date#toISOString exactly, or the record is unreadable.
  const badTimes = [
    "1",
    "not-a-date",
    "2026-02-30T00:00:00.000Z",
    "2026-12-16T22:00:00.000+01:00",
  ].map((completedAt, index) => {
    const path = join(dir, fingerprint("time" + index) + ".json");
    const record = { version: 1, state: "completed", ...request, completedAt, data: null };
    writeFileSync(path, JSON.stringify(record));
    return path;
  });
  const badOwner = join(dir, fingerprint("owner") + ".json");
  const owner = { pid: 1, processToken: null, startedAt: "yesterday" };
  writeFileSync(badOwner, JSON.stringify({ version: 1, state: "pending", ...request, owner }));
  const leftover = join(dir, ".x.json.00000000-0000-0000-0000-000000000000.tmp");
  writeFileSync(leftover, "");
  utimesSync(leftover, 0, 0);
  const now = Date.now() + 7 * 86400000;
  const early = sweepReceipts(dir, { now: now - 60000 });
  assert.equal(early.removed, 0);
  assert.deepEqual(early.unreadable.toSorted(), [future, unreadable, ...badTimes, badOwner].sort());
  assert.equal(sweepReceipts(dir, { now: now + 365 * 86400000 }).removed, 1);
  assert.deepEqual(
    readdirSync(dir).filter((name) => name.endsWith(".json")).length,
    8,
    "pending and unreadable receipts remain",
  );
  assert.ok(!readdirSync(dir).some((name) => name.endsWith(".tmp")));
});

void test("process tokens do not depend on the caller's time zone", (t) => {
  const zone = process.env.TZ;
  t.after(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });
  // Exercise the macOS ps branch, which formats the start time in local time.
  const tokens = ["UTC", "Asia/Tokyo", "America/Los_Angeles"].map((tz) => {
    process.env.TZ = tz;
    return processToken(process.pid, "darwin");
  });
  assert.match(tokens[0] ?? "", /\d\d:\d\d:\d\d/u, "ps -o lstart= reports a start time");
  assert.equal(new Set(tokens).size, 1, tokens.join(" | "));
});
