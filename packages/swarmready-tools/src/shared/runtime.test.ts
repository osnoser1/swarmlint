import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  atomicWrite,
  envelope,
  fingerprint,
  readOptional,
  readReceipt,
  requirePlatform,
  runId,
  sweepReceipts,
  ToolError,
  writeReceipt,
} from "./index.ts";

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
void test("receipts preserve the winner, reject conflicting keys and expire after seven days", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "receipts-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const key = "put/1";
  const receipt = { fingerprint: fingerprint("payload"), data: "first" };
  assert.equal(readReceipt(dir, key, receipt.fingerprint), undefined);
  writeReceipt(dir, key, receipt);
  assert.deepEqual(writeReceipt(dir, key, { ...receipt, data: "second" }), receipt);
  assert.throws(() => writeReceipt(dir, key, { fingerprint: "changed", data: null }), /put\/1/u);
  const path = join(dir, fingerprint(key) + ".json");
  utimesSync(path, 0, 0);
  const status = join(dir, "status.json");
  atomicWrite(status, "old");
  atomicWrite(status, "new");
  assert.equal(sweepReceipts(dir, 7 * 86400000 - 1), 0);
  assert.equal(sweepReceipts(dir, 7 * 86400000), 1);
  assert.deepEqual(readdirSync(dir), ["status.json"]);
  assert.equal(readOptional(status), "new");
});
