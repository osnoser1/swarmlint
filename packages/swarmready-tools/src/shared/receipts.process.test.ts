import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test, type TestContext } from "node:test";

import { withMaintenanceLock } from "./lock.ts";
import { fingerprint, reserveReceipt } from "./receipts.ts";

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
