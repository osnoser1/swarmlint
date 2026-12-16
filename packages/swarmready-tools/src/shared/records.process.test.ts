import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

// Each child corrupts the receipt, host-id and lock owner record the same
// way, then runs their readers: a reservation and a sweep, hostId, and lock
// contention. A reader that blocks would hang the test, so each case runs in
// a child with a deadline.
const child = `import { execFileSync } from "node:child_process";
import { chmodSync, lstatSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const { fingerprint, hostId, processToken, reserveReceipt, sweepReceipts, withMaintenanceLock } =
  await import("./index.ts");
const [dir, name] = process.argv.slice(1);
const request = { command: "put", fingerprint: fingerprint("request") };
const completedAt = new Date(0).toISOString();
const startedAt = new Date().toISOString();
const json = {
  receipt: { version: 1, state: "completed", ...request, completedAt, data: "test" },
  owner: { version: 1, pid: process.pid, processToken: processToken(process.pid), startedAt },
};
const valid = { ...json, host: "0123456789abcdef0123456789abcdef" };
const text = (kind) => (kind === "host" ? valid.host : JSON.stringify(valid[kind]));
const edit = (kind, change) => (kind === "host" ? undefined : JSON.stringify(change(json[kind])));
const corruptions = {
  fifo: () => "",
  "dangling symlink": () => "",
  "symlink to a valid file": text,
  directory: () => "",
  "invalid UTF-8": (kind) => {
    const bytes = Buffer.from(text(kind));
    bytes[bytes.length - 3] = 0xff;
    return bytes;
  },
  "truncated JSON": (kind) => text(kind).slice(0, -2),
  oversized: (kind) => text(kind) + " ".repeat(1 << 20),
  "missing version": (kind) => edit(kind, ({ version, ...rest }) => rest),
  "string version": (kind) => edit(kind, (record) => ({ ...record, version: "1" })),
  "newer version": (kind) => edit(kind, (record) => ({ ...record, version: 2 })),
  "invalid timestamp": (kind) =>
    edit(kind, (record) =>
      kind === "receipt" ? { ...record, completedAt: "yesterday" } : { ...record, startedAt: "yesterday" },
    ),
  "no read permission": text,
};
// Returns false when the corruption does not apply to this kind of record.
function corrupt(path, kind) {
  const content = corruptions[name](kind);
  if (content === undefined) return false;
  if (name === "fifo") execFileSync("mkfifo", [path]);
  else if (name === "dangling symlink") symlinkSync(path + ".missing", path);
  else if (name === "symlink to a valid file") {
    writeFileSync(path + ".target", content);
    symlinkSync(path + ".target", path);
  } else if (name === "directory") mkdirSync(path);
  else writeFileSync(path, content);
  if (name === "no read permission") chmodSync(path, 0);
  return true;
}
const result = {};
const path = join(dir, fingerprint("key") + ".json");
if (corrupt(path, "receipt")) {
  const lock = (work) => withMaintenanceLock(join(dir, "receipts.sqlite"), work);
  try {
    const reserved = await reserveReceipt(dir, "key", request, { lock });
    result.receipt = reserved.replay ? "replay " + JSON.stringify(reserved.data) : "reserved";
  } catch (error) {
    result.receipt = error.code;
  }
  const swept = sweepReceipts(dir, { now: Date.now() + 365 * 86400000 });
  const kept = lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  result.receipt += kept && swept.unreadable.includes(path) ? ", kept" : ", swept";
}
const root = join(dir, "host");
mkdirSync(root);
if (corrupt(join(root, "host-id"), "host")) {
  try {
    result.host = "id " + hostId(root);
  } catch (error) {
    result.host = error.code;
  }
}
const lockPath = join(dir, "lock.sqlite");
const record = lockPath + ".owner.json";
result.owner = await withMaintenanceLock(lockPath, async () => {
  rmSync(record);
  if (!corrupt(record, "owner")) return undefined;
  try {
    await withMaintenanceLock(lockPath, () => undefined, { waitMs: 0 });
    return "entered";
  } catch (error) {
    return error.code + (error.message.includes("unknown process") ? ", unknown holder" : ", named holder");
  } finally {
    rmSync(record, { recursive: true, force: true });
  }
});
console.log(JSON.stringify(result));`;

const root = process.getuid?.() === 0;
const cases = [
  "fifo",
  "dangling symlink",
  "symlink to a valid file",
  "directory",
  "invalid UTF-8",
  "truncated JSON",
  "oversized",
  "missing version",
  "string version",
  "newer version",
  "invalid timestamp",
  // Root reads files whatever their mode.
  ...(root ? [] : ["no read permission"]),
];
const textOnly = new Set([
  "missing version",
  "string version",
  "newer version",
  "invalid timestamp",
]);

void test("every record reader reports each corrupt entry without blocking, following or sweeping it", async (t) => {
  const run = promisify(execFile);
  const actual = await Promise.all(
    cases.map(async (name) => {
      const dir = mkdtempSync(join(tmpdir(), "records-"));
      t.after(() => rmSync(dir, { recursive: true, force: true }));
      try {
        const { stdout } = await run(
          process.execPath,
          ["--input-type=module", "-e", child, dir, name],
          { cwd: import.meta.dirname, encoding: "utf8", timeout: 30000 },
        );
        return [name, JSON.parse(stdout) as unknown];
      } catch (error) {
        const { killed, stderr } = error as { killed?: boolean; stderr?: string };
        return [name, killed === true ? "timed out" : "failed: " + String(stderr)];
      }
    }),
  );
  const expected = cases.map((name) => [
    name,
    {
      receipt: (name === "newer version" ? "UNSUPPORTED_RECORD" : "UNREADABLE_RECORD") + ", kept",
      ...(textOnly.has(name) ? {} : { host: "INVALID_HOST_ID" }),
      owner: "LOCK_BUSY, unknown holder",
    },
  ]);
  assert.deepEqual(Object.fromEntries(actual), Object.fromEntries(expected));
});
