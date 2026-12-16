import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import {
  atomicWrite,
  emit,
  envelope,
  exitStatus,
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

void test("schema 1 carries actionable errors and coded warnings", () => {
  const error = new ToolError("BUSY", "Busy", "Retry");
  const warning = { code: "EVIDENCE_RESOLVER_FAILED", message: "Offline", extra: true };
  assert.deepEqual(envelope("swarmready evidence put", null, error, [warning]), {
    schema: 1,
    command: "swarmready evidence put",
    ok: false,
    data: null,
    warnings: [{ code: "EVIDENCE_RESOLVER_FAILED", message: "Offline" }],
    error: { code: "BUSY", message: "Busy", nextAction: "Retry" },
  });
  assert.throws(() => requirePlatform("win32"), { code: "UNSUPPORTED_PLATFORM" });
});

void test("usage and config errors exit 2 and warnings go to stderr", (t) => {
  for (const code of ["EVIDENCE_USAGE", "EVIDENCE_CONFIG", "USAGE"])
    assert.equal(exitStatus(code), 2);
  for (const code of ["EVIDENCE_IO", "EVIDENCE_USAGE_LIMIT", "MISUSAGE", "COMMAND_FAILED"])
    assert.equal(exitStatus(code), 1);
  const stderr = t.mock.method(console, "error", () => undefined);
  const stdout = t.mock.method(console, "log", () => undefined);
  const previous = process.exitCode;
  t.after(() => {
    process.exitCode = previous;
  });
  const warnings = [{ code: "EVIDENCE_RESOLVER_FAILED", message: "Offline\n\u001b[31mfallback" }];
  emit(envelope("swarmready evidence put", "done", null, warnings), false);
  assert.equal(process.exitCode, previous);
  emit(
    envelope("swarmready evidence put", null, new ToolError("EVIDENCE_CONFIG", "Bad", "Fix")),
    false,
  );
  assert.equal(process.exitCode, 2);
  emit(
    envelope("swarmready evidence put", null, new ToolError("EVIDENCE_IO", "Lost", "Retry")),
    true,
  );
  assert.equal(process.exitCode, 1);
  const lines = (calls: { arguments: unknown[] }[]) => calls.map((call) => call.arguments[0]);
  assert.deepEqual(lines(stderr.mock.calls), [
    "EVIDENCE_RESOLVER_FAILED Offline fallback",
    "EVIDENCE_CONFIG Bad Fix",
  ]);
  assert.equal(lines(stdout.mock.calls)[0], "done");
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
  assert.throws(() => reserved.plan({ runId: "run" }), {
    code: "EVIDENCE_IN_PROGRESS",
    message: /took over key/u,
  });
  assert.throws(() => reserved.complete(null), { code: "EVIDENCE_USAGE" });
  reserved.abandon();
  assert.equal(readFileSync(path, "utf8"), foreign);
});

void test("a reservation rejects calls made while it serializes", async (t) => {
  const dir = temporary(t);
  const lock = <T>(work: () => T) => withMaintenanceLock(join(dir, "lock.sqlite"), work);
  const request = { command: "put", fingerprint: fingerprint("A") };
  const reserved = await reserveReceipt(dir, "key", request, { lock });
  assert.equal(reserved.replay, false);
  const codes: unknown[] = [];
  const reenter = (call: () => void) => ({
    toJSON() {
      try {
        call();
      } catch (error) {
        codes.push((error as { code?: unknown }).code);
      }
      return "A";
    },
  });
  reserved.plan(reenter(() => reserved.complete("B")));
  reserved.complete(reenter(() => reserved.plan("B")));
  assert.deepEqual(codes, ["EVIDENCE_USAGE", "EVIDENCE_USAGE"]);
  assert.deepEqual(await reserveReceipt(dir, "key", request, { lock }), {
    replay: true,
    data: "A",
  });
  // A failed serialization leaves the reservation open for another attempt.
  const other = await reserveReceipt(dir, "other", request, { lock });
  assert.equal(other.replay, false);
  assert.throws(() => other.complete(1n), TypeError);
  other.complete("C");
  assert.deepEqual(await reserveReceipt(dir, "other", request, { lock }), {
    replay: true,
    data: "C",
  });
});

void test("a reservation keeps the request it was made with", async (t) => {
  const dir = temporary(t);
  const lock = <T>(work: () => T) => withMaintenanceLock(join(dir, "lock.sqlite"), work);
  const request = { command: "put", fingerprint: fingerprint("A") };
  const reserved = await reserveReceipt(dir, "key", request, { lock });
  assert.equal(reserved.replay, false);
  reserved.plan("A");
  request.fingerprint = fingerprint("B");
  reserved.complete("A");
  await assert.rejects(reserveReceipt(dir, "key", request, { lock }), {
    code: "EVIDENCE_IDEMPOTENCY_MISMATCH",
  });
  const original = { command: "put", fingerprint: fingerprint("A") };
  assert.deepEqual(await reserveReceipt(dir, "key", original, { lock }), {
    replay: true,
    data: "A",
  });
});

void test("recovery writes only the receipt it recovered and replays what it wrote", async (t) => {
  const dir = temporary(t);
  const lock = <T>(work: () => T) => withMaintenanceLock(join(dir, "lock.sqlite"), work);
  const request = { command: "put", fingerprint: fingerprint("A") };
  const path = join(dir, fingerprint("key") + ".json");
  // PID 99999999 exceeds pid_max on Linux and macOS, so this owner is dead.
  const owner = { pid: 99999999, processToken: null, startedAt: new Date().toISOString() };
  const dead = { version: 1, state: "pending", ...request, reservation: "dead", owner };
  writeFileSync(path, JSON.stringify(dead));
  await assert.rejects(
    reserveReceipt(dir, "key", request, {
      lock,
      recover: () => {
        rmSync(path);
        return { data: "A" };
      },
    }),
    { code: "EVIDENCE_USAGE" },
  );
  writeFileSync(path, JSON.stringify(dead));
  let reads = 0;
  const replay = await reserveReceipt(dir, "key", request, {
    lock,
    recover: () => ({
      get data() {
        reads++;
        return "read " + reads;
      },
    }),
  });
  assert.deepEqual(replay, { replay: true, data: "read 1" });
  assert.deepEqual(await reserveReceipt(dir, "key", request, { lock }), replay);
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
  // Recovery leaves the owner on a completed receipt; it must stay valid too.
  const completedAt = new Date().toISOString();
  const recovered = { version: 1, state: "completed", ...request, reservation: "r", completedAt };
  const goodOwner = { pid: 1, processToken: null, startedAt: completedAt };
  writeFileSync(
    join(dir, fingerprint("recovered") + ".json"),
    JSON.stringify({ ...recovered, owner: goodOwner }),
  );
  const badCompleted = join(dir, fingerprint("completed owner") + ".json");
  writeFileSync(badCompleted, JSON.stringify({ ...recovered, owner }));
  const badPending = join(dir, fingerprint("pending time") + ".json");
  const pending = { state: "pending", owner: goodOwner, completedAt: "yesterday" };
  writeFileSync(badPending, JSON.stringify({ ...recovered, ...pending }));
  await assert.rejects(reserveReceipt(dir, "completed owner", request, { lock }), {
    code: "UNREADABLE_RECORD",
  });
  const leftover = join(dir, ".x.json.00000000-0000-0000-0000-000000000000.tmp");
  writeFileSync(leftover, "");
  utimesSync(leftover, 0, 0);
  const now = Date.now() + 7 * 86400000;
  const early = sweepReceipts(dir, { now: now - 60000 });
  assert.equal(early.removed, 0);
  const damaged = [future, unreadable, ...badTimes, badOwner, badCompleted, badPending];
  assert.deepEqual(early.unreadable.toSorted(), damaged.sort());
  assert.equal(sweepReceipts(dir, { now: now + 365 * 86400000 }).removed, 2);
  assert.deepEqual(
    readdirSync(dir).filter((name) => name.endsWith(".json")).length,
    10,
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
