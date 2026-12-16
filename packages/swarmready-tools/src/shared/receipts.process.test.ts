import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test, type TestContext } from "node:test";

import { toolError } from "../main.ts";
import { codes } from "../tools/evidence.ts";
import { withMaintenanceLock } from "./lock.ts";
import { ToolError } from "./output.ts";
import { currentOwner } from "./process.ts";
import { fingerprint, reserveReceipt, sweepReceipts } from "./receipts.ts";

const request = { command: "put", fingerprint: "f".repeat(64) };

function temporary(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "receipts-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function firstLine(child: ChildProcessWithoutNullStreams) {
  const [line] = (await once(createInterface({ input: child.stdout }), "line")) as [string];
  return line;
}

void test("concurrent reservations of one key admit one owner until it dies", async (t) => {
  const dir = temporary(t);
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
      stdio: ["pipe", "pipe", "pipe"],
    }),
  );
  const exits = children.map((child) => once(child, "exit"));
  t.after(() => {
    for (const child of children) child.kill("SIGKILL");
  });
  const outcomes = await Promise.all(children.map(firstLine));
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

void test("a retry without recovery keeps a killed owner's receipt instead of repeating its effect", async (t) => {
  const dir = temporary(t);
  const log = join(dir, "effects.log");
  // A writer that plans and applies its effect, then dies before complete().
  const source = `import {appendFileSync} from "node:fs";
import {reserveReceipt, withMaintenanceLock} from "./index.ts";
const [dir, log, effect] = process.argv.slice(1);
try {
  const reserved = await reserveReceipt(dir, "key", ${JSON.stringify(request)}, {
    lock: (work) => withMaintenanceLock(dir + "/lock.sqlite", work),
  });
  reserved.plan({ effect });
  appendFileSync(log, effect);
  console.log("applied");
  for await (const chunk of process.stdin) break;
} catch (error) {
  console.log(error.code);
}`;
  const start = (effect: string) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", source, dir, log, effect], {
      cwd: import.meta.dirname,
    });
    t.after(() => child.kill("SIGKILL"));
    return { child, exited: once(child, "exit") };
  };
  const first = start("A");
  assert.equal(await firstLine(first.child), "applied");
  first.child.kill("SIGKILL");
  await first.exited;
  const retry = start("B");
  assert.equal(await firstLine(retry.child), "EVIDENCE_RECOVERY_REQUIRED");
  await retry.exited;
  assert.equal(readFileSync(log, "utf8"), "A");
  const path = join(dir, fingerprint("key") + ".json");
  const pending = JSON.parse(readFileSync(path, "utf8")) as { state: string; effects: unknown };
  assert.deepEqual([pending.state, pending.effects], ["pending", { effect: "A" }]);
  const lock = <T>(work: () => T) => withMaintenanceLock(join(dir, "lock.sqlite"), work);
  const recovered = await reserveReceipt(dir, "key", request, {
    lock,
    recover: (effects) =>
      readFileSync(log, "utf8").includes((effects as { effect: string }).effect)
        ? { data: effects }
        : undefined,
  });
  assert.deepEqual(recovered, { replay: true, data: { effect: "A" } });
  assert.equal(readFileSync(log, "utf8"), "A");
});

void test("a closed reservation never touches a later owner's receipt", async (t) => {
  const dir = temporary(t);
  const log = join(dir, "effects.log");
  writeFileSync(log, "");
  // Each child runs one reservation command per stdin line and prints the outcome.
  const source = `import {appendFileSync} from "node:fs";
import {createInterface} from "node:readline";
import {reserveReceipt, withMaintenanceLock} from "./index.ts";
const [dir, log, name] = process.argv.slice(1);
let reserved;
for await (const line of createInterface({ input: process.stdin })) {
  try {
    if (line === "reserve") {
      reserved = await reserveReceipt(dir, "key", ${JSON.stringify(request)}, {
        lock: (work) => withMaintenanceLock(dir + "/lock.sqlite", work),
      });
      console.log(reserved.replay ? "replay" : "reserved");
    } else if (line === "apply") {
      reserved.plan({ effect: name });
      appendFileSync(log, name);
      console.log("applied");
    } else {
      reserved[line]({ effect: name });
      console.log("ok");
    }
  } catch (error) {
    console.log(error.code);
  }
}`;
  const start = (name: string) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", source, dir, log, name], {
      cwd: import.meta.dirname,
    });
    t.after(() => child.kill("SIGKILL"));
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const exited = once(child, "exit");
    return {
      async send(command: string) {
        child.stdin.write(command + "\n");
        return (await lines.next()).value as string | undefined;
      },
      async end() {
        child.stdin.end();
        return (await exited)[0] as number | null;
      },
    };
  };
  const [a, b, c] = [start("A"), start("B"), start("C")];
  assert.equal(await a.send("reserve"), "reserved");
  assert.equal(await a.send("abandon"), "ok");
  assert.equal(await b.send("reserve"), "reserved");
  assert.equal(await b.send("apply"), "applied");
  // A's handle is closed: abandon() is a no-op and plan()/complete() are usage errors.
  assert.equal(await a.send("abandon"), "ok");
  assert.equal(await a.send("apply"), "EVIDENCE_USAGE");
  assert.equal(await a.send("complete"), "EVIDENCE_USAGE");
  assert.equal(await c.send("reserve"), "EVIDENCE_IN_PROGRESS");
  assert.equal(readFileSync(log, "utf8"), "B");
  assert.equal(await b.send("complete"), "ok");
  assert.equal(await b.send("complete"), "EVIDENCE_USAGE");
  assert.equal(await b.send("abandon"), "ok");
  assert.equal(await c.send("reserve"), "replay");
  assert.deepEqual(await Promise.all([a.end(), b.end(), c.end()]), [0, 0, 0]);
  assert.equal(readFileSync(log, "utf8"), "B");
});

void test("caller code inside complete() cannot hand the key to another process", async (t) => {
  const dir = temporary(t);
  const log = join(dir, "effects.log");
  writeFileSync(log, "");
  const lock = <T>(work: () => T) => withMaintenanceLock(join(dir, "lock.sqlite"), work);
  // B applies and completes its own effect whenever it can reserve the key.
  const other = `import {appendFileSync} from "node:fs";
import {reserveReceipt, withMaintenanceLock} from "./index.ts";
const [dir, log] = process.argv.slice(1);
try {
  const reserved = await reserveReceipt(dir, "key", ${JSON.stringify(request)}, {
    lock: (work) => withMaintenanceLock(dir + "/lock.sqlite", work),
  });
  if (reserved.replay) console.log("replay");
  else {
    reserved.plan({ effect: "B" });
    appendFileSync(log, "B");
    reserved.complete({ effect: "B" });
    console.log("completed");
  }
} catch (error) {
  console.log(error.code);
}`;
  const reserved = await reserveReceipt(dir, "key", request, { lock });
  assert.equal(reserved.replay, false);
  reserved.plan({ effect: "A" });
  appendFileSync(log, "A");
  const inner: { abandon?: unknown; other?: string } = {};
  // toJSON abandons the reservation and runs B before A's write finishes.
  reserved.complete({
    toJSON() {
      try {
        reserved.abandon();
      } catch (error) {
        inner.abandon = (error as { code?: unknown }).code;
      }
      const result = spawnSync(process.execPath, ["--input-type=module", "-e", other, dir, log], {
        cwd: import.meta.dirname,
        encoding: "utf8",
      });
      inner.other = result.stdout.trim();
      return { effect: "A" };
    },
  });
  assert.deepEqual(inner, { abandon: "EVIDENCE_USAGE", other: "EVIDENCE_IN_PROGRESS" });
  assert.equal(readFileSync(log, "utf8"), "A");
  assert.deepEqual(await reserveReceipt(dir, "key", request, { lock }), {
    replay: true,
    data: { effect: "A" },
  });
});

void test("invalid owners block recovery and replay and survive receipt sweeps", async (t) => {
  const owner = currentOwner();
  const corruptions = [
    ["empty token", { processToken: "" }],
    ["out-of-range PID", { pid: 4294967296 }],
    ["zero PID", { pid: 0 }],
    ["fractional PID", { pid: 1.5 }],
  ] as const;
  for (const state of ["pending", "completed"] as const) {
    for (const [name, corruption] of corruptions) {
      await t.test(state + ": " + name, async (t) => {
        const dir = temporary(t);
        const lock = <T>(work: () => T) => withMaintenanceLock(join(dir, "lock.sqlite"), work);
        const key = "key";
        const path = join(dir, fingerprint(key) + ".json");
        const receipt = JSON.stringify({
          version: 1,
          ...request,
          reservation: "original",
          owner: { ...owner, ...corruption },
          ...(state === "pending"
            ? { state, effects: { runId: "A" } }
            : { state, completedAt: new Date(0).toISOString(), data: { runId: "A" } }),
        });
        writeFileSync(path, receipt);
        const recover = t.mock.fn(() => undefined);
        await assert.rejects(reserveReceipt(dir, key, request, { lock, recover }), (error) => {
          assert.ok(error instanceof ToolError);
          assert.equal(error.code, "UNREADABLE_RECORD");
          assert.equal(toolError(error, codes).code, "EVIDENCE_IO");
          return true;
        });
        assert.equal(recover.mock.callCount(), 0);
        assert.deepEqual(await lock(() => sweepReceipts(dir)), { removed: 0, unreadable: [path] });
        assert.equal(readFileSync(path, "utf8"), receipt);
      });
    }
  }
});

// A reservation loop that never ends blocks its process, so these run in a
// child that the test kills after a deadline.
function reserveInChild(dir: string, keys: string[], prelude = "") {
  const source = `${prelude}
const { reserveReceipt, withMaintenanceLock } = await import("./index.ts");
const [dir, ...keys] = process.argv.slice(1);
for (const key of keys) {
  try {
    const reserved = await reserveReceipt(dir, key, ${JSON.stringify(request)}, {
      lock: (work) => withMaintenanceLock(dir + "/lock.sqlite", work),
    });
    console.log(reserved.replay ? "replay" : "reserved");
  } catch (error) {
    console.log(error.code + " " + error.message);
  }
}`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", source, dir, ...keys], {
    cwd: import.meta.dirname,
    encoding: "utf8",
    timeout: 20000,
  });
  assert.equal(result.status, 0, "the reservation did not finish: " + result.stderr);
  return result.stdout.trim().split("\n");
}

void test("entries that cannot be receipts are reported instead of looping or followed", (t) => {
  const dir = temporary(t);
  const path = (key: string) => join(dir, fingerprint(key) + ".json");
  symlinkSync(join(dir, "missing"), path("dangling"));
  mkdirSync(path("directory"));
  const target = join(dir, "elsewhere.json");
  const completedAt = new Date(0).toISOString();
  writeFileSync(
    target,
    JSON.stringify({ version: 1, state: "completed", ...request, completedAt }),
  );
  symlinkSync(target, path("linked"));
  const keys = ["dangling", "directory", "linked"];
  const outcomes = reserveInChild(dir, keys);
  assert.deepEqual(
    outcomes,
    keys.map((key) => "UNREADABLE_RECORD " + path(key) + " is not a regular file."),
  );
  const swept = sweepReceipts(dir, { now: Date.now() + 365 * 86400000 });
  assert.deepEqual(swept, { removed: 0, unreadable: keys.map(path).sort() });
  if (process.getuid?.() !== 0) {
    writeFileSync(path("private"), "{}");
    chmodSync(path("private"), 0);
    assert.deepEqual(reserveInChild(dir, ["private"]), [
      "UNREADABLE_RECORD Cannot read " + path("private") + ".",
    ]);
  }
});

void test("a receipt that keeps vanishing ends the reservation after a few attempts", (t) => {
  const dir = temporary(t);
  // Every no-clobber create reports EEXIST, yet nothing is left to read.
  const prelude = `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
fs.linkSync = () => { throw Object.assign(new Error("exists"), { code: "EEXIST" }); };
syncBuiltinESMExports();`;
  assert.deepEqual(reserveInChild(dir, ["key"], prelude), [
    "EVIDENCE_IN_PROGRESS The receipt of key key changed 5 times while reserving it.",
  ]);
});
