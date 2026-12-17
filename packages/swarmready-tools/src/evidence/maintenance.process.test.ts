import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, renameSync, statSync, utimesSync } from "node:fs";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { currentOwner, fingerprint, shellQuote, writeRecord } from "../shared/index.ts";
import { day, summary } from "./links.ts";
import { record } from "./records.ts";
import { locked } from "./reservation.ts";
import { DAY, retention } from "./retention.ts";
import { makeStore } from "./store.ts";
import type { ChangeRequestState, DurableRunOptions } from "./types.ts";

delete process.env.AGENT_EVIDENCE_ROOT;
process.env.AGENT_EVIDENCE_NO_BACKGROUND_PRUNE = "1";
function setup(t: TestContext, repo = "github.com/test/store") {
  const root = mkdtempSync(join(tmpdir(), "maint-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const base = join(root, "v2", repo);
  const config = {
    root,
    policy: {
      inspectPath() {},
      inspector() {
        return { update() {}, finish() {} };
      },
    },
    quotas: { diskHeadroomBytes: 0 },
  };
  const store = makeStore(config).openRepo(repo);
  const put = (opts: Partial<DurableRunOptions> = {}) =>
    store.withDurableRun({ producer: "test", ...opts }, async ({ dir }) => {
      writeFileSync(join(dir, "a"), "data");
    });
  function crash(step: string) {
    const child = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
import {makeStore} from "./store.ts";
import {writeFileSync} from "node:fs";
const [root,repo,step]=process.argv.slice(1);
const store=makeStore({root,policy:{inspectPath(){},inspector(){return {update(){},finish(){}}}},quotas:{diskHeadroomBytes:0}},{checkpoint(name){if(name===step)process.kill(process.pid,"SIGKILL")}}).openRepo(repo);
if(step==="published")await store.withDurableRun({producer:"test",pr:4,idempotencyKey:"key",pin:{ref:"r",reason:"test"}},async({dir})=>{writeFileSync(dir+"/a","x");});
else await store.prune({apply:true,now:new Date(Date.now()+40*86400000)});
`,
        root,
        repo,
        step,
      ],
      { cwd: import.meta.dirname, encoding: "utf8", timeout: 10000 },
    );
    assert.equal(child.signal, "SIGKILL", child.stderr);
  }
  return { base, repo, store, put, crash, config };
}

void test("scheduled retention uses cached activity, terminal events and the unknown fallback", async (t) => {
  const { base, store, put } = setup(t);
  for (let pr = 1; pr <= 4; pr++) await put({ pr });
  const now = Date.now();
  const states: ChangeRequestState[] = [
    { state: "open", updatedAt: new Date(now + 5 * DAY).toISOString() },
    { state: "merged" },
    { state: "closed" },
    { state: "unknown" },
  ];
  const first = await store.prune({
    apply: true,
    now: new Date(now),
    resolver: async (refs) =>
      new Map(
        refs.map(({ repo, id }, i) => [
          JSON.stringify([repo, id]),
          states[i] ?? { state: "unknown" },
        ]),
      ),
  });
  assert.deepEqual(first.issues, []);
  assert.equal((await store.prune({ now: new Date(now + 22 * DAY) })).removedRuns, 2);
  assert.equal(readdirSync(join(base, "runs")).length, 4);
  const opts = { apply: true, now: new Date(now + 22 * DAY), idempotencyKey: "prune" };
  const report = await store.prune(opts);
  assert.deepEqual(report.issues, []);
  assert.equal(report.removedRuns, 2);
  assert.deepEqual(await store.prune(opts), report);
  assert.equal(report.removedBlobs, 0);
  assert.equal((await store.prune({ apply: true, now: new Date(now + 27 * DAY) })).removedRuns, 1);
  assert.equal((await store.prune({ apply: true, now: new Date(now + 31 * DAY) })).removedBlobs, 1);
});

void test("pins and unreadable protection records keep evidence", async (t) => {
  const { base, store, put } = setup(t);
  await put({ pin: { ref: "r", reason: "test", days: null } });
  await put();
  const bad = join(base, "pins", "broken.json");
  writeFileSync(bad, "{");
  const opts = { apply: true, now: new Date(Date.now() + 400 * DAY) };
  const r = await store.prune(opts);
  assert.equal(r.removedRuns, 0);
  assert.ok(r.issues.length);
  rmSync(bad);
  assert.equal((await store.prune(opts)).removedRuns, 1);
});

for (const step of ["gc-moved", "gc-unlink"])
  void test("SIGKILL at " + step + " leaves recoverable GC", async (t) => {
    const { base, store, put, crash } = setup(t);
    const run = await put();
    crash(step);
    const path = join(base, "gc.pending.json");
    assert.ok(existsSync(path));
    const r = await store.reconcile({ apply: true });
    assert.equal(r.recoveredJournalEntries, 1);
    assert.equal(existsSync(path), false);
    assert.equal(existsSync(run.directory), step === "gc-moved");
    await store.reconcile({ apply: true });
    assert.equal(
      (JSON.parse(readFileSync(join(base, "status.json"), "utf8")) as { runs: number }).runs,
      step === "gc-moved" ? 1 : 0,
    );
  });

void test("reconcile repairs publication and leaves live and malformed owners alone", async (t) => {
  const { base, store, crash } = setup(t);
  crash("published");
  const r = await store.reconcile({ apply: true });
  assert.deepEqual(r.issues, []);
  assert.equal(readdirSync(join(base, "links/change-request/pr-4")).length, 1);
  assert.equal(readdirSync(join(base, "pins")).length, 1);
  assert.equal(r.repairedReceipts, 1);
  for (const [i, owner] of [
    JSON.stringify({ version: 1, ...currentOwner(), startedAt: new Date(0).toISOString() }),
    "{",
  ].entries()) {
    const path = join(base, "incoming", "stage-12345678-1234-1234-1234-12345678901" + i);
    mkdirSync(path, { mode: 0o700 });
    writeFileSync(join(path, ".owner.json"), owner);
    await store.reconcile({ apply: true });
    assert.ok(existsSync(path));
  }
});

function future(days = 40) {
  return new Date(Date.now() + days * DAY);
}
function crPath(base: string, id: string) {
  return join(base, "links/change-request", id, ".cr-state.json");
}

void test("normalizes UTC timestamps and isolates malformed answers by key and field", async (t) => {
  const { base, store, put, repo } = setup(t);
  for (let pr = 1; pr <= 3; pr++) await put({ pr });
  const now = future(22);
  const recent = future(21).toISOString().slice(0, 10) + "T10:00:00";
  const r = await store.prune({
    apply: true,
    now,
    resolver: async (refs) =>
      new Map(
        refs.map(({ id }, i) => [
          JSON.stringify([repo, id]),
          { state: "open", updatedAt: recent + ["Z", "+01:00", "+00:00"][i] },
        ]),
      ),
  });
  assert.equal(r.removedRuns, 0);
  assert.equal(r.issues.length, 1);
  assert.match(r.issues[0]?.message ?? "", /pr-2.*updatedAt/u);
  assert.equal(r.hasMore, true);
  for (const id of ["pr-1", "pr-3"])
    assert.equal(record(crPath(base, id))?.updatedAt, recent + ".000Z");
});

for (const kind of ["callback", "command"])
  void test(kind + " failure defers uncached TTL and preserves offline fallback", async (t) => {
    const { put, store } = setup(t);
    await put({ pr: 1 });
    const opts = { apply: true, now: future() };
    const r = await store.prune({
      ...opts,
      resolver:
        kind === "callback"
          ? async () => {
              throw new Error("forge unreachable");
            }
          : { mode: "command", command: ["false"] },
    });
    assert.equal(r.issues[0]?.code, "EVIDENCE_RESOLVER_FAILED");
    if (kind === "callback") assert.match(r.issues[0].message, /forge unreachable/u);
    assert.equal(r.removedRuns, 0);
    assert.equal(r.hasMore, true);
    assert.equal((await store.prune({ ...opts, resolver: { mode: "offline" } })).removedRuns, 1);
  });

void test("resolver timeout reserves local work and resumes at the next batch", async (t) => {
  const { base, store, put, config, repo } = setup(t);
  await put({ pr: 1 });
  await put({ pr: 2 });
  await put({ idempotencyKey: "old" });
  const stage = join(base, "incoming", "stage-12345678-1234-1234-1234-123456789012");
  mkdirSync(stage, { mode: 0o700 });
  writeFileSync(
    join(stage, ".owner.json"),
    JSON.stringify({ version: 1, ...currentOwner(), processToken: "dead" }),
  );
  const quarantine = join(base, "quarantine/refused-test");
  mkdirSync(quarantine, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(quarantine, ".refused.json"),
    JSON.stringify({ version: 1, createdAt: new Date().toISOString() }),
  );
  const opts = { apply: true, now: future(), maxWorkMs: 2000 };
  const configured = makeStore({
    ...config,
    changeRequestResolver: {
      mode: "command",
      command: [process.execPath, "-e", "setInterval(()=>{},10000)"],
      batchSize: 1,
    },
  }).openRepo(repo);
  const r = await configured.prune(opts);
  assert.equal(r.removedRuns, 1);
  assert.equal(r.removedReceipts, 1);
  assert.equal(r.removedQuarantineEntries, 1);
  assert.equal(r.removedStages, 1);
  assert.equal(r.hasMore, true);
  assert.equal(r.issues[0]?.code, "EVIDENCE_RESOLVER_FAILED");
  const asked: string[] = [];
  await store.prune({
    ...opts,
    resolver: async (refs) => {
      asked.push(...refs.map((x) => x.id));
      return new Map();
    },
  });
  assert.equal(asked[0], "pr-2");
});

void test("partial resolver options inherit the command and skip empty link directories", async (t) => {
  const { repo, put, base, config } = setup(t);
  await put({ pr: 1 });
  mkdirSync(join(base, "links/change-request/pr-2"), { mode: 0o700 });
  const command = [
    process.execPath,
    "-e",
    `const refs=JSON.parse(require("node:fs").readFileSync(0,"utf8"));
  console.log(JSON.stringify(Object.fromEntries(refs.map(({repo,id})=>[JSON.stringify([repo,id]),{state:"open"}]))))`,
  ];
  const store = makeStore({
    ...config,
    changeRequestResolver: { mode: "command", command },
  }).openRepo(repo);
  await store.prune({ apply: true, resolver: { batchSize: 1 } });
  assert.ok(existsSync(crPath(base, "pr-1")));
  assert.ok(!existsSync(crPath(base, "pr-2")));
});

void test("terminal cache without event time expires from observation", async (t) => {
  const { base, store, put } = setup(t);
  await put({ pr: 1 });
  writeFileSync(
    crPath(base, "pr-1"),
    JSON.stringify({ version: 1, state: "closed", checkedAt: future(21).toISOString() }),
  );
  assert.equal((await store.prune({ now: future(22) })).removedRuns, 0);
  assert.equal((await store.prune({ now: future(36) })).removedRuns, 1);
});

void test("a newer link rechecks closed state and a concurrent cache update wins", async (t) => {
  const { base, store, put, repo } = setup(t);
  await put({ pr: 1 });
  const path = crPath(base, "pr-1");
  const old = new Date(0).toISOString();
  writeFileSync(
    path,
    JSON.stringify({ version: 1, state: "closed", closedAt: old, checkedAt: old }),
  );
  const key = JSON.stringify([repo, "pr-1"]);
  await store.prune({ apply: true, resolver: async () => new Map([[key, { state: "open" }]]) });
  assert.equal(record(path)?.state, "open");
  assert.equal(record(path)?.closedAt, undefined);
  const newer = {
    version: 1,
    state: "open",
    updatedAt: future(39).toISOString(),
    checkedAt: future().toISOString(),
  };
  const r = await store.prune({
    apply: true,
    now: future(),
    resolver: async () => {
      writeRecord(path, JSON.stringify(newer));
      return new Map([[key, { state: "merged", mergedAt: old }]]);
    },
  });
  assert.equal(r.removedRuns, 0);
  assert.deepEqual(record(path), newer);
});

void test("report-only resolution leaves the tree unchanged", async (t) => {
  const { base, repo, put, store } = setup(t);
  await put({ pr: 1 });
  const tree = () => readdirSync(base, { recursive: true }).map(String).sort();
  const before = tree();
  await store.prune({
    now: future(),
    resolver: async () => new Map([[JSON.stringify([repo, "pr-1"]), { state: "merged" }]]),
  });
  assert.deepEqual(tree(), before);
});

void test("clean maintenance leaves pointers, status and cursor untouched", async (t) => {
  const { base, store, put } = setup(t);
  const run = await put({ pr: 1, actor: { agentRunId: "agent" } });
  const opts = { apply: true, now: new Date() };
  await store.prune(opts);
  await store.prune(opts);
  const dirs = [
    "by-day/" + day(run.runId),
    "producer/test",
    "agent/" + fingerprint("agent"),
    "change-request/pr-1",
  ];
  const stamps = () =>
    [
      ...dirs.map((d) => join(base, "links", d)),
      join(base, "status.json"),
      join(base, "prune-cursor.json"),
    ].map((p) => statSync(p, { bigint: true }).ctimeNs);
  const before = stamps();
  await store.prune(opts);
  assert.deepEqual(stamps(), before);
  const path = join(base, "links/agent", fingerprint("agent"), run.runId + ".json");
  rmSync(path);
  assert.equal((await store.reconcile({ apply: true })).repairedPointers, 1);
  assert.ok(existsSync(path));
});

void test("reconcile preserves invalid status and rebuilds once", async (t) => {
  const { base, store, put } = setup(t);
  await put();
  await store.reconcile({ apply: true });
  await put();
  const path = join(base, "status.json");
  const invalid = JSON.stringify({ version: 1, runs: -1 });
  writeFileSync(path, invalid);
  for (let i = 0; i < 2; i++) {
    const { issues } = await store.reconcile({ apply: true });
    assert.equal(issues.filter((i) => i.path === path + ".invalid").length, 1);
    assert.equal(readFileSync(path + ".invalid", "utf8"), invalid);
    assert.equal(record(path)?.runs, 2);
    assert.equal(record(path)?.logicalBytes, 8);
  }
});

void test("moved-aside records are reported once and leave TTL unblocked", async (t) => {
  const { base, store, put } = setup(t);
  await put({ pin: { reason: "test", ref: "r", days: null } });
  await put({ idempotencyKey: "old" });
  const bad = join(base, "pins/broken.json");
  writeFileSync(bad, "{");
  const opts = { apply: true, now: future() };
  assert.equal((await store.prune(opts)).removedRuns, 0);
  renameSync(bad, bad + ".invalid");
  for (const name of ["runs", "incoming", "idempotency"])
    writeFileSync(join(base, name, "broken.json.invalid"), "{");
  const r = await store.prune(opts);
  assert.equal(r.removedRuns, 1);
  assert.equal(r.issues.length, 4);
  assert.equal(new Set(r.issues.map((i) => i.path)).size, 4);
  for (const i of r.issues) {
    assert.match(i.message, /preserved/iu);
    assert.ok(existsSync(i.path));
  }
});

for (const operation of ["prune", "reconcile"] as const)
  void test(operation + " --all isolates corrupt and busy repositories", async (t) => {
    const { config, base, put } = setup(t);
    const host = makeStore(config);
    await put();
    for (const key of ["aaa", "zzz"])
      await host.openRepo("test/" + key).withDurableRun({ producer: "test" }, async () => 0);
    writeFileSync(join(base, "../aaa/.repo.json"), "{");
    const { repos } = await locked(base, async () =>
      host[operation]({ apply: true, all: true, now: future(), maxWorkMs: 1000 }),
    );
    assert.deepEqual(
      repos.map((r) => r.issues[0]?.code),
      ["EVIDENCE_IO", "EVIDENCE_LOCK_TIMEOUT", undefined],
    );
    assert.deepEqual(
      repos.map((r) => r.hasMore),
      [true, true, false],
    );
    assert.equal(record(join(base, "../zzz/status.json"))?.runs, operation === "prune" ? 0 : 1);
    assert.equal(repos[2]?.removedStages, 0);
    assert.equal(repos[2].removedBlobs, 0);
  });

void test("a missing blob reports recovery and allows unrelated TTL", async (t) => {
  const { base, store, put } = setup(t);
  await put();
  const other = await store.withDurableRun({ producer: "test" }, async ({ dir }) =>
    writeFileSync(join(dir, "a"), "different"),
  );
  const digest = fingerprint("data");
  rmSync(join(base, "blobs/sha256", digest.slice(0, 2), digest));
  const r = await store.prune({ apply: true, now: future() });
  assert.equal(r.issues[0]?.code, "EVIDENCE_INVALID_RUN");
  assert.match(r.issues[0].nextAction ?? "", /verified copy/u);
  assert.ok(!existsSync(other.directory));
});

void test("reappearing worktree clears the disappearance observation", async (t) => {
  const { base, put, config } = setup(t);
  const { manifest } = await put();
  manifest.source.worktree = base;
  const dir = join(base, "links/worktree", fingerprint(base));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, ".worktree.json");
  writeFileSync(
    path,
    JSON.stringify({ version: 1, path: base, goneObservedAt: new Date().toISOString() }),
  );
  retention(base, manifest, config, Date.now(), new Map(), true);
  assert.equal(record(path)?.goneObservedAt, null);
});

void test("prepared journal without trash can be cleared despite invalid run metadata", async (t) => {
  const { base, store, put } = setup(t);
  await put();
  const path = join(base, "gc.pending.json");
  const id = randomUUID();
  writeFileSync(
    path,
    JSON.stringify({
      version: 1,
      entries: [{ id, kind: "run", phase: "prepared", trash: join(base, "trash", id) }],
    }),
  );
  assert.equal((await store.reconcile({ apply: true })).recoveredJournalEntries, 1);
  assert.ok(!existsSync(path));
  assert.equal(record(join(base, "status.json"))?.runs, 1);
});

for (const kind of ["pin", "link"])
  void test(kind + " added after gc-moved restores the run", async (t) => {
    const { base, repo, put, config } = setup(t);
    const run = await put();
    const store = makeStore(config, {
      checkpoint(step) {
        if (step !== "gc-moved") return;
        const pinId = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b-12345678";
        const dir = join(base, kind === "pin" ? "pins" : "links/change-request/pr-9");
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        const path = join(dir, (kind === "pin" ? pinId : run.runId) + ".json");
        const data =
          kind === "pin"
            ? {
                pinId,
                reason: "test",
                ref: "r",
                createdBy: null,
                createdAt: new Date().toISOString(),
                expiresAt: null,
                runIds: [run.runId],
              }
            : { ...summary(run.manifest), linkedAt: new Date().toISOString() };
        writeFileSync(path, JSON.stringify({ version: 1, ...data }));
      },
    }).openRepo(repo);
    const r = await store.prune({ apply: true, now: future() });
    assert.deepEqual(r.issues, []);
    assert.equal(r.removedRuns, 0);
    assert.ok(existsSync(run.directory));
    assert.ok(!existsSync(join(base, "gc.pending.json")));
  });

void test("hung callback leaves uncached runs intact and uses cached activity", async (t) => {
  const { base, put, store } = setup(t);
  const cached = await put({ pr: 1 });
  const uncached = await put({ pr: 2 });
  const local = await put();
  writeFileSync(
    crPath(base, "pr-1"),
    JSON.stringify({
      version: 1,
      state: "open",
      checkedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }),
  );
  const r = await store.prune({
    apply: true,
    now: future(),
    maxWorkMs: 3000,
    resolver: () => new Promise(() => {}),
  });
  assert.equal(r.hasMore, true);
  assert.match(r.issues[0]?.message ?? "", /timed out/u);
  assert.ok(!existsSync(local.directory));
  assert.ok(!existsSync(cached.directory));
  assert.ok(existsSync(uncached.directory));
});

for (const scenario of [
  "unlinked",
  "ownerless",
  "missing fileCount",
  "invalid producer",
  "numeric agentRunId",
  "malformed owner",
  "vanished",
  "unrelated cache",
  "moved pin",
  "unknown",
  "open",
  "merged",
  "closed",
  "pinned",
  "indefinite",
  "duplicate",
  "backwards",
  "live",
  "gone",
] as const) {
  void test("verifyRef and prune agree at the TTL boundary for " + scenario, async (t) => {
    const { base, repo, config } = setup(t);
    const stage = join(base, "incoming", "stage-" + randomUUID());
    let vanished = false;
    const store = makeStore(
      { ...config, retention: { minWorktreeGoneDays: 30 } },
      {
        checkpoint(step) {
          if (scenario === "vanished" && step === "stages-listed" && existsSync(stage)) {
            rmSync(stage, { recursive: true });
            vanished = true;
          }
        },
      },
    ).openRepo(repo);
    const brokenPointer = ["missing fileCount", "invalid producer", "numeric agentRunId"].includes(
      scenario,
    );
    const linked =
      brokenPointer || ["unknown", "open", "merged", "closed", "pinned"].includes(scenario);
    const { runId, manifest, directory } = await store.withDurableRun(
      { producer: "test", ...(linked ? { pr: 1 } : {}) },
      async ({ dir }) => {
        writeFileSync(join(dir, "a"), "data");
      },
    );
    const created = Date.parse(manifest.createdAt);
    const observed = new Date(created + 3 * DAY).toISOString();
    if (linked && scenario !== "unknown") {
      writeRecord(
        join(base, "links/change-request/pr-1/.cr-state.json"),
        JSON.stringify({
          version: 1,
          state: brokenPointer ? "merged" : scenario === "pinned" ? "closed" : scenario,
          checkedAt: observed,
          ...(scenario === "open" ? { updatedAt: observed } : {}),
        }),
      );
    }
    if (scenario === "live" || scenario === "gone") {
      const tree = scenario === "live" ? base : join(base, "absent");
      manifest.source.worktree = tree;
      writeRecord(join(directory, "manifest.json"), JSON.stringify(manifest));
      const dir = join(base, "links/worktree", fingerprint(tree));
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeRecord(
        join(dir, ".worktree.json"),
        JSON.stringify({ version: 1, path: tree, goneObservedAt: observed }),
      );
    }
    let expected: number | null =
      created +
      {
        unlinked: 14,
        ownerless: 14,
        "missing fileCount": 0,
        "invalid producer": 0,
        "numeric agentRunId": 0,
        "malformed owner": 14,
        vanished: 14,
        "unrelated cache": 14,
        "moved pin": 14,
        unknown: 21,
        open: 24,
        merged: 33,
        closed: 17,
        pinned: 40,
        live: 14,
        gone: 33,
        indefinite: 0,
        duplicate: 0,
        backwards: 0,
      }[scenario] *
        DAY;
    if (["pinned", "indefinite", "duplicate", "backwards"].includes(scenario)) {
      const invalid = scenario === "duplicate" || scenario === "backwards";
      const target = invalid
        ? (await store.withDurableRun({ producer: "test" }, async () => {})).runId
        : runId;
      const pin = await store.pin({
        runIds: [target],
        ref: "proof",
        reason: "audit",
        days: scenario === "indefinite" ? null : 40,
      });
      if (invalid) {
        if (scenario === "duplicate") pin.runIds.push(target);
        else pin.expiresAt = pin.createdAt;
        writeRecord(join(base, "pins", pin.pinId + ".json"), JSON.stringify(pin));
      }
      expected = !invalid && pin.expiresAt !== null ? Date.parse(pin.expiresAt) : null;
    }
    if (brokenPointer) {
      const path = join(base, "links/change-request/pr-1", runId + ".json");
      const pointer = record(path);
      assert.ok(pointer);
      if (scenario === "missing fileCount") delete pointer.fileCount;
      if (scenario === "invalid producer") pointer.producer = "Not Kebab";
      if (scenario === "numeric agentRunId") pointer.agentRunId = 7;
      writeRecord(path, JSON.stringify(pointer));
      expected = null;
    }
    if (scenario === "moved pin") {
      const bad = join(base, "pins/broken.json");
      mkdirSync(join(base, "pins"), { recursive: true, mode: 0o700 });
      writeFileSync(bad, "{");
      const report = await store.prune({ apply: false });
      const dest = join(base, "broken.json.invalid");
      assert.ok(
        report.issues.some(
          (i) => i.nextAction?.endsWith("mv " + shellQuote(bad) + " " + shellQuote(dest)) === true,
        ),
        JSON.stringify(report.issues),
      );
      renameSync(bad, dest);
      writeFileSync(bad + ".invalid", "{");
      assert.deepEqual((await store.query({ pinned: true })).runs, []);
      assert.equal((await store.size({ refresh: true })).runs, 1);
      assert.equal((await makeStore(config).size({ all: true })).totals.runs, 1);
      const preserved = (await store.prune({ apply: false })).issues;
      assert.deepEqual(preserved.map((i) => i.path).sort(), [dest, bad + ".invalid"].sort());
      for (const i of preserved) assert.match(i.message, /preserved/iu);
    }
    if (scenario === "unrelated cache") {
      await store.withDurableRun({ producer: "test", pr: 7 }, async () => {});
      writeFileSync(crPath(base, "pr-7"), "{");
    }
    const stale = scenario === "ownerless" || scenario === "malformed owner";
    if (stale) {
      mkdirSync(stage, { mode: 0o700 });
      if (scenario === "malformed owner") writeFileSync(join(stage, ".owner.json"), "{");
      const young = new Date(Date.now());
      utimesSync(stage, young, young);
    }
    const result = await store.verifyRef({
      version: 1,
      repo,
      runId,
      path: "a",
      sha256: fingerprint("data"),
    });
    assert.ok(result.ok);
    assert.equal(
      result.retention.earliestPruneAt,
      expected === null ? null : new Date(expected).toISOString(),
    );
    const before = await store.prune({
      apply: true,
      now: new Date(expected === null ? created + 365 * DAY : expected - 1),
    });
    assert.equal(before.removedRuns, 0);
    if (brokenPointer) assert.ok(before.issues.some((i) => i.message.includes(runId + ".json")));
    assert.ok(existsSync(directory));
    if (stale || scenario === "vanished") {
      assert.deepEqual(before.issues, []);
      assert.equal(before.removedStages, 0);
      assert.equal(existsSync(stage), stale);
      if (stale) {
        const old = new Date(Date.now() - 3600000);
        utimesSync(stage, old, old);
      } else mkdirSync(stage, { mode: 0o700 });
    }
    if (expected !== null) {
      const at = await store.prune({ apply: true, now: new Date(expected) });
      if (stale || scenario === "vanished") {
        if (scenario === "vanished") assert.ok(vanished);
        assert.deepEqual(at.issues, []);
        assert.equal(at.removedStages, stale ? 1 : 0);
        assert.ok(!existsSync(stage));
        assert.deepEqual((await store.reconcile({ apply: true })).issues, []);
      }
      assert.equal(at.removedRuns, 1, JSON.stringify(at.issues));
      assert.ok(!existsSync(directory));
    }
  });
}

void test("an unreadable stage intent still protects published evidence", async (t) => {
  const { base, store, put } = setup(t);
  const run = await put();
  const stage = join(base, "incoming", "stage-" + randomUUID());
  mkdirSync(stage, { mode: 0o700 });
  const path = join(stage, ".intent.json");
  writeFileSync(path, "{");
  const r = await store.prune({ apply: true, now: future() });
  assert.deepEqual(
    r.issues.map((i) => i.path),
    [path],
  );
  assert.equal(r.removedStages, 0);
  assert.equal(r.removedRuns, 0);
  assert.ok(existsSync(run.directory));
});

void test("a simulated clock 15 days ahead preserves a new ownerless stage", async (t) => {
  const { base, store, put } = setup(t);
  await put();
  const stage = join(base, "incoming", "stage-" + randomUUID());
  mkdirSync(stage, { mode: 0o700 });
  const report = await store.prune({ apply: true, now: future(15) });
  assert.equal(report.removedStages, 0);
  assert.ok(existsSync(stage));
});

for (const kind of ["unsupported", "inaccessible"]) {
  void test("an " + kind + " owner protects only its intended run", async (t) => {
    if (kind === "inaccessible" && process.getuid?.() === 0)
      return t.skip("Root can read mode 000");
    const { base, store, put } = setup(t);
    const run = await put();
    const other = await put();
    const stage = join(base, "incoming", "stage-" + randomUUID());
    mkdirSync(stage, { mode: 0o700 });
    const path = join(stage, ".owner.json");
    writeRecord(
      path,
      JSON.stringify({ ...currentOwner(), version: kind === "unsupported" ? 2 : 1 }),
    );
    if (kind === "inaccessible") chmodSync(path, 0);
    writeRecord(join(stage, ".intent.json"), JSON.stringify({ version: 1, runId: run.runId }));
    const old = new Date(Date.now() - 3600000);
    utimesSync(stage, old, old);
    const report = await store.prune({ apply: true, now: future() });
    assert.equal(report.removedStages, 0);
    assert.ok(existsSync(stage));
    assert.ok(existsSync(run.directory));
    assert.ok(!existsSync(other.directory));
    const issue = report.issues.find((i) => i.path === path);
    assert.ok(issue?.nextAction !== undefined);
    if (kind === "unsupported") assert.match(issue.nextAction, /Upgrade swarmready/u);
  });
}

void test("a repo named pins keeps its cursor recovery inside the repo", async (t) => {
  const { base, store, put } = setup(t, "github.com/test/pins");
  await put();
  const path = join(base, "prune-cursor.json");
  writeFileSync(path, "{");
  await assert.rejects(store.prune({ apply: true }), {
    code: "EVIDENCE_IO",
    nextAction:
      "Inspect it, then move it aside: mv " +
      shellQuote(path) +
      " " +
      shellQuote(path + ".invalid"),
  });
});

void test("an unsupported pin recommends an upgrade", async (t) => {
  const { base, store, put } = setup(t);
  await put();
  mkdirSync(join(base, "pins"), { recursive: true, mode: 0o700 });
  writeRecord(join(base, "pins/new.json"), JSON.stringify({ version: 2 }));
  const report = await store.prune({ apply: true, now: future() });
  assert.equal(report.removedRuns, 0);
  assert.ok(report.issues.some((i) => i.nextAction?.includes("Upgrade swarmready") === true));
});

void test("a writer reports a reclaimed stage with a retry action", async (t) => {
  const { store } = setup(t);
  await assert.rejects(
    store.withDurableRun({ producer: "test" }, async ({ dir }) => {
      rmSync(join(dir, ".."), { recursive: true });
    }),
    {
      code: "EVIDENCE_IO",
      nextAction: "Retry the write; maintenance reclaimed a stage it considered abandoned.",
    },
  );
});

void test("a pinned burst stays visible to metrics, then physical pressure refuses the next write", async (t) => {
  const { repo, config } = setup(t);
  const host = makeStore({ ...config, quotas: { diskHeadroomBytes: 0, repoHighBytes: 2 } });
  const store = host.openRepo(repo);
  const run = await store.withDurableRun(
    { producer: "test", pin: { ref: "r", reason: "test", days: null } },
    async ({ dir }) => {
      writeFileSync(join(dir, "a"), "data");
    },
  );
  assert.equal(run.overCap, true);
  const list = "swarmready evidence list --repo " + repo;
  assert.equal(run.warnings.find((w) => w.code === "EVIDENCE_OVER_CAP")?.nextAction, list);
  const { samples } = await host.metrics({ all: true });
  assert.equal(samples.find((s) => s.name === "agent_evidence_over_cap")?.value, 1);
  assert.equal(samples.find((s) => s.name === "agent_evidence_logical_bytes")?.value, 4);
  assert.equal(samples.find((s) => s.name === "agent_evidence_pending_markers")?.value, 1);
  await store.reconcile({ apply: true });
  const next = await store.withDurableRun({ producer: "test" }, async () => 0);
  assert.equal(
    next.warnings.find((w) => w.code === "EVIDENCE_PINNED_BYTES")?.nextAction,
    list + " --pinned",
  );
  const full = makeStore(config, {
    statfs: () => ({ type: 0, bsize: 1, blocks: 1e9, bavail: 0 }),
  }).openRepo(repo);
  await assert.rejects(
    full.withDurableRun({ producer: "test" }, async () => assert.fail()),
    { code: "EVIDENCE_DISK_HEADROOM" },
  );
  assert.ok(existsSync(run.directory));
});

void test("repo pressure evicts cached merged runs before the TTL, keeping open runs", async (t) => {
  const { config, repo, put, store } = setup(t);
  const open = await put({ pr: 1 });
  const merged = await put({ pr: 2 });
  await store.prune({
    apply: true,
    resolver: async (refs) =>
      new Map(
        refs.map(({ repo: key, id }) => [
          JSON.stringify([key, id]),
          { state: id === "pr-1" ? "open" : "merged" },
        ]),
      ),
  });
  const host = makeStore({
    ...config,
    repos: { [repo]: { quotas: { repoHighBytes: 6, repoLowBytes: 4 } } },
  });
  await host.openRepo(repo).withDurableRun({ producer: "test" }, async () => 0);
  assert.ok(existsSync(open.directory));
  assert.equal(existsSync(merged.directory), false);
  const { samples } = await host.metrics({ repo });
  assert.equal(
    samples.find((s) => "reason" in s.labels && s.labels.reason === "repo_high")?.value,
    1,
  );
  assert.equal(samples.find((s) => s.name === "agent_evidence_logical_bytes")?.value, 4);
});

void test("explicit quotas require all limits", async (t) => {
  const { config, repo } = setup(t);
  const store = makeStore({ ...config, quotas: { strategy: "explicit" } }).openRepo(repo);
  await assert.rejects(
    store.withDurableRun({ producer: "test" }, async () => 0),
    { code: "EVIDENCE_CONFIG" },
  );
});

void test("emergency admission measures free bytes again after reclaiming a known orphan", async (t) => {
  const { base, config, repo, put, store } = setup(t);
  const old = await put({ pr: 2 });
  await store.prune({
    apply: true,
    resolver: async (refs) =>
      new Map(refs.map(({ repo: key, id }) => [JSON.stringify([key, id]), { state: "merged" }])),
  });
  const digest = old.manifest.files[0]?.sha256 ?? "";
  const blob = join(base, "blobs/sha256", digest.slice(0, 2), digest);
  assert.ok(existsSync(blob));
  const host = makeStore(config, {
    statfs: () => ({ type: 0, bsize: 1, blocks: 1e9, bavail: existsSync(blob) ? 0 : 1e9 }),
  });
  await host.openRepo(repo).withDurableRun({ producer: "test" }, async () => 0);
  assert.equal(existsSync(blob), false);
  assert.equal(
    (await host.metrics({ all: true })).samples.find(
      (s) => "reason" in s.labels && s.labels.reason === "disk_headroom",
    )?.value,
    1,
  );
});

void test("host admission reclaims another repo under the host lock", async (t) => {
  const { config, put, store } = setup(t);
  const old = await put({ pr: 1 });
  await store.prune({
    apply: true,
    resolver: async (refs) =>
      new Map(refs.map(({ repo, id }) => [JSON.stringify([repo, id]), { state: "closed" }])),
  });
  const host = makeStore({ ...config, quotas: { hostHighBytes: 2, diskHeadroomBytes: 0 } });
  await host.openRepo("test/second").withDurableRun({ producer: "test" }, async () => 0);
  assert.equal(existsSync(old.directory), false);
  assert.equal(
    (await host.metrics({ all: true })).samples
      .filter((s) => "reason" in s.labels && s.labels.reason === "host_high")
      .reduce((sum, s) => sum + s.value, 0),
    1,
  );
});

void test("an unexplained pin after the move rolls GC back before pointer removal", async (t) => {
  const { base, repo, config, put } = setup(t);
  const run = await put();
  const store = makeStore(config, {
    checkpoint(step) {
      if (step !== "gc-moved") return;
      mkdirSync(join(base, "pins"), { recursive: true, mode: 0o700 });
      writeFileSync(join(base, "pins/bad.json"), "{");
    },
  }).openRepo(repo);
  const report = await store.prune({ apply: true, now: new Date(Date.now() + 60 * DAY) });
  assert.ok(report.issues.length);
  assert.equal(report.removedRuns, 0);
  assert.ok(existsSync(run.directory));
  assert.ok(existsSync(join(base, "links/producer/test", run.runId + ".json")));
});

void test("host size and prune honor the same repo overrides as metrics and verifyRef", async (t) => {
  const { config, repo, put } = setup(t);
  const { runId, manifest } = await put();
  const host = makeStore({
    ...config,
    repos: { [repo]: { quotas: { repoHighBytes: 2 }, retention: { unlinkedDays: 20 } } },
  });
  assert.equal((await host.size({ all: true })).repos[0]?.overCap, true);
  const { samples } = await host.metrics({ repo });
  assert.equal(samples.find((s) => s.name === "agent_evidence_over_cap")?.value, 1);
  const result = await host.openRepo(repo).verifyRef({
    version: 1,
    repo,
    runId,
    path: "a",
    sha256: fingerprint("data"),
  });
  assert.ok(result.ok);
  const expiry = Date.parse(manifest.createdAt) + 20 * DAY;
  assert.equal(result.retention.earliestPruneAt, new Date(expiry).toISOString());
  for (const offset of [-1, 0]) {
    const report = await host.prune({ all: true, apply: true, now: new Date(expiry + offset) });
    assert.equal(report.repos[0]?.removedRuns, offset === 0 ? 1 : 0);
  }
});

async function closedRun(t: TestContext) {
  const fixture = setup(t);
  const run = await fixture.put({ pr: 1 });
  await fixture.store.prune({
    apply: true,
    resolver: async (refs) =>
      new Map(refs.map(({ repo, id }) => [JSON.stringify([repo, id]), { state: "closed" }])),
  });
  return { ...fixture, run };
}

for (const contention of ["eight writers", "a busy repo"] as const)
  void test("emergency admission waits for " + contention, async (t) => {
    const { config, base, repo, run } = await closedRun(t);
    const store = makeStore(config, {
      statfs: () => ({
        type: 0,
        bsize: 1,
        blocks: 1e12,
        bavail: existsSync(run.directory) ? 0 : 1e12,
      }),
    }).openRepo(repo);
    const write = () => store.withDurableRun({ producer: "test" }, async () => 0);
    if (contention === "eight writers") {
      await Promise.all(Array.from({ length: 8 }, write));
    } else {
      const source = `import { locked } from "./reservation.ts";
        await locked(process.argv[1], async () => {
          console.log("held");
          await new Promise(resolve => setTimeout(resolve, 3000));
        });`;
      const child = spawn(process.execPath, ["--input-type=module", "-e", source, base], {
        cwd: import.meta.dirname,
        stdio: ["ignore", "pipe", "inherit"],
      });
      const exited = once(child, "exit");
      t.after(() => {
        child.kill();
      });
      const ready = await Promise.race([once(child.stdout, "data"), exited]);
      assert.equal(String(ready[0]).trim(), "held");
      await write();
      assert.equal((await exited)[0], 0);
    }
    assert.equal(existsSync(run.directory), false);
  });

for (const fault of ["snapshot", "backlog", "quota"] as const)
  void test("emergency eviction skips a repo with a bad " + fault, async (t) => {
    const { config, repo, run } = await closedRun(t);
    const other = "github.com/test/other";
    const sibling = makeStore(config).openRepo(other);
    for (let i = 0; i < (fault === "backlog" ? 5 : 1); i++)
      await sibling.withDurableRun({ producer: "test" }, async () => i);
    if (fault === "snapshot") writeFileSync(join(config.root, "v2", other, "status.json"), "{");
    const host = makeStore(
      {
        ...config,
        pendingMarkerThreshold: 1,
        repos: fault === "quota" ? { [other]: { quotas: { repoHighBytes: -1 } } } : {},
      },
      {
        statfs: () => ({
          type: 0,
          bsize: 1,
          blocks: 1e12,
          bavail: existsSync(run.directory) ? 0 : 1e12,
        }),
      },
    );
    const result = await host.openRepo(repo).withDurableRun({ producer: "test" }, async () => 0);
    assert.equal(existsSync(run.directory), false);
    if (fault === "quota") {
      assert.ok(
        result.warnings.some((w) => w.code === "EVIDENCE_CONFIG" && w.message.includes(other)),
      );
      await assert.rejects(
        host.openRepo(other).withDurableRun({ producer: "test" }, async () => assert.fail()),
        {
          code: "EVIDENCE_CONFIG",
          message: "Invalid evidence quotas for " + other + ".",
        },
      );
    } else {
      assert.ok(
        result.warnings.some(
          (w) => w.nextAction === "swarmready evidence reconcile --repo " + other + " --apply",
        ),
      );
    }
  });

void test("a corrupt prune request is preserved and reported without blocking logical eviction", async (t) => {
  const { base, config, repo, run, store } = await closedRun(t);
  const dir = join(base, "prune-requests");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const marker = join(dir, "000000000001.json");
  writeFileSync(marker, "{}");
  const host = makeStore({
    ...config,
    quotas: { diskHeadroomBytes: 0, repoHighBytes: 1, repoLowBytes: 0 },
  });
  const result = await host.openRepo(repo).withDurableRun({ producer: "test" }, async () => 0);
  assert.equal(existsSync(run.directory), false);
  assert.deepEqual(
    result.warnings.filter((w) => w.code === "EVIDENCE_IO").map((w) => w.path),
    [marker],
  );
  assert.equal(readFileSync(marker + ".invalid", "utf8"), "{}");
  assert.ok(
    (await store.reconcile({ apply: true })).issues.some((i) => i.path === marker + ".invalid"),
  );
  await store.withDurableRun({ producer: "test" }, async ({ dir }) =>
    writeFileSync(join(dir, "a"), "more"),
  );
  const next = await host.openRepo(repo).withDurableRun({ producer: "test" }, async () => 0);
  assert.equal(next.overCap, true);
  assert.ok(!next.warnings.some((w) => w.code === "EVIDENCE_IO"));
});

void test("inline maintenance forwards the cache repair once per repo", async (t) => {
  const { base, config, repo, run } = await closedRun(t);
  const path = crPath(base, "pr-1");
  writeFileSync(path, "{");
  const store = makeStore({
    ...config,
    quotas: { diskHeadroomBytes: 0, repoHighBytes: 1, hostHighBytes: 1 },
  }).openRepo(repo);
  const result = await store.withDurableRun({ producer: "test" }, async () => 0);
  const issues = result.warnings.filter((w) => w.code === "EVIDENCE_IO");
  assert.equal(issues.length, 1);
  assert.equal(issues[0]?.path, run.runId);
  assert.equal(
    issues[0].nextAction,
    "Inspect it, then move it aside: mv " + shellQuote(path) + " " + shellQuote(path + ".invalid"),
  );
});

void test("repo timeout overrides preserve a shared callback for an old open request", async (t) => {
  const { config, repo, put } = setup(t);
  const run = await put({ pr: 1 });
  const now = Date.now() + 25 * DAY;
  let calls = 0;
  const host = makeStore({
    ...config,
    changeRequestResolver: async (refs) => {
      calls++;
      return new Map(
        refs.map(({ repo: key, id }) => [
          JSON.stringify([key, id]),
          { state: "open", updatedAt: new Date(now - DAY).toISOString() },
        ]),
      );
    },
    repos: { [repo]: { changeRequestResolver: { timeoutMs: 2000 } } },
  });
  const report = await host.openRepo(repo).prune({ apply: true, now: new Date(now) });
  assert.equal(calls, 1);
  assert.equal(report.removedRuns, 0);
  assert.ok(existsSync(run.directory));
});

void test("inline pressure skips busy locks and cools down after one empty scan", async (t) => {
  const { base, config, repo, put } = setup(t);
  await put();
  let scans = 0;
  const store = makeStore(
    { ...config, quotas: { diskHeadroomBytes: 0, repoHighBytes: 1, hostHighBytes: 1 } },
    {
      checkpoint(step) {
        if (step === "stages-listed") scans++;
      },
    },
  ).openRepo(repo);
  const write = () => store.withDurableRun({ producer: "test" }, async () => 0);
  await locked(base, async () => {
    assert.equal((await write()).overCap, true);
    assert.equal(scans, 0);
    assert.equal(readdirSync(join(base, "prune-requests")).length, 1);
  });
  await write();
  await write();
  assert.equal(scans, 1);
});

void test("host eviction ranks closed requests ahead of older unlinked runs in a larger repo", async (t) => {
  const { config, repo, run } = await closedRun(t);
  const other = "github.com/test/larger";
  const sibling = makeStore(config).openRepo(other);
  const now = Date.now;
  t.mock.method(Date, "now", () => now() - 3 * DAY);
  const unlinked = await sibling.withDurableRun({ producer: "test" }, async ({ dir }) => {
    writeFileSync(join(dir, "a"), "12345678");
  });
  t.mock.restoreAll();
  const host = makeStore({
    ...config,
    quotas: { diskHeadroomBytes: 0, hostHighBytes: 11, hostLowBytes: 8, repoHighBytes: 100 },
  });
  await host.openRepo(repo).withDurableRun({ producer: "test" }, async () => 0);
  assert.equal(existsSync(run.directory), false);
  assert.ok(existsSync(unlinked.directory));
});

void test("an unreadable sibling snapshot does not block eviction to the repo low watermark", async (t) => {
  const { config, repo, run } = await closedRun(t);
  const other = "github.com/test/other";
  await makeStore(config)
    .openRepo(other)
    .withDurableRun({ producer: "test" }, async () => 0);
  writeFileSync(join(config.root, "v2", other, "status.json"), "{");
  const host = makeStore({
    ...config,
    repos: {
      [repo]: { quotas: { repoHighBytes: 1, repoLowBytes: 0 } },
      [other]: { quotas: { repoHighBytes: -1 } },
    },
  });
  const result = await host.openRepo(repo).withDurableRun({ producer: "test" }, async () => 0);
  assert.equal(existsSync(run.directory), false);
  assert.ok(
    result.warnings.some(
      (w) => w.nextAction === "swarmready evidence reconcile --repo " + other + " --apply",
    ),
  );
  await assert.rejects(
    host.openRepo(other).withDurableRun({ producer: "test" }, async () => assert.fail()),
    {
      code: "EVIDENCE_CONFIG",
      message: "Invalid evidence quotas for " + other + ".",
    },
  );
});
