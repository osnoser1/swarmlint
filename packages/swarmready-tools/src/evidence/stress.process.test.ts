import assert from "node:assert/strict";
import { execFileSync, fork } from "node:child_process";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { ownerAlive, parseOwner, readRecord } from "../shared/index.ts";
import { changeRequest, put, store, type Fixture } from "../test/stress-actor.ts";
import { pins } from "./query.ts";
import { manifestFor } from "./records.ts";

const long = process.env.SWARMREADY_STRESS === "1";

function fixture(dir: string, writers: number) {
  const worktree = join(dir, "checkout");
  mkdirSync(worktree);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: worktree });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test",
      "-c",
      "commit.gpgSign=false",
      "commit",
      "--allow-empty",
      "-qm",
      "initial",
    ],
    { cwd: worktree },
  );
  writeFileSync(join(worktree, "proof"), "anchor");
  writeFileSync(join(dir, "shared"), "shared");
  for (let i = 1; i < writers; i += 2) writeFileSync(join(dir, "unique-" + i), "unique-" + i);
  return store(dir).openRepo({ worktree });
}

async function race(f: Fixture, writers: number, chaos: boolean, seed: number) {
  let state = seed;
  function random(n: number) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * n);
  }
  const victims = new Map<number, string>();
  if (chaos) {
    const pool = Array.from({ length: writers }, (_, i) => i);
    for (const point of [
      "linked",
      "published",
      "timer",
      ...Array.from(
        { length: Math.floor(writers / 8) },
        () => ["stage", "manifest", "day", "indexed"][random(4)] ?? "stage",
      ),
    ]) {
      const [victim] = pool.splice(random(pool.length), 1);
      assert.ok(victim !== undefined);
      victims.set(victim, point);
    }
  }
  const failures: Record<string, number> = {};
  const committed: string[] = [];
  const children = [];
  try {
    for (let id = 0; id < writers + 1; id++) {
      const kill = victims.get(id);
      const child = fork(new URL("../test/stress-actor.ts", import.meta.url), [], {
        execArgv: [],
        timeout: 60000,
      });
      const job = { ...f, id, role: id === writers ? "reader" : "writer", kill };
      const wait = random(6);
      let ready = false;
      let result = false;
      child.on("message", (msg: string | { ids: string[] }) => {
        if (msg === "ready") ready = true;
        else if (msg === "timer") setTimeout(() => child.kill("SIGKILL"), wait);
        else if (typeof msg === "string") failures[msg] = (failures[msg] ?? 0) + 1;
        else {
          result = true;
          committed.push(...msg.ids);
        }
      });
      const closed = once(child, "close");
      children.push({
        child,
        job,
        closed,
        started: Promise.race([once(child, "message"), closed]),
        ok: () => ready && result,
      });
    }
    await Promise.all(children.map((c) => c.started));
    for (const { child, job } of children) if (child.connected) child.send(job);
    for (const { job, closed, ok } of children) {
      const outcome: unknown[] = await closed;
      assert.deepEqual(
        outcome,
        job.kill !== undefined ? [null, "SIGKILL"] : [0, null],
        JSON.stringify(job),
      );
      if (job.kill === undefined) assert.ok(ok());
    }
    return { committed, victims, failures };
  } finally {
    for (const { child } of children)
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await Promise.allSettled(children.map((c) => c.closed));
  }
}

function checkLinks(base: string) {
  // Count every name, including links in abandoned stages and temporary files.
  const counts = new Map<bigint, number>();
  for (const entry of readdirSync(base, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const { ino } = statSync(join(entry.parentPath, entry.name), { bigint: true });
    counts.set(ino, (counts.get(ino) ?? 0) + 1);
  }
  for (const file of readdirSync(join(base, "blobs/sha256"), {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!file.isFile()) continue;
    const blob = statSync(join(file.parentPath, file.name), { bigint: true });
    assert.equal(Number(blob.nlink), counts.get(blob.ino));
  }
}

async function audit(
  f: Fixture,
  writers: number,
  committed: string[],
  victims: Map<number, string>,
) {
  const repo = store(f.dir).openRepo(f.repo);
  const base = join(f.dir, "store/v2", f.repo);
  const incoming = join(base, "incoming");
  const stages = readdirSync(incoming);
  assert.equal(stages.length, victims.size);
  for (const stage of stages) {
    const owner = parseOwner(readRecord(join(incoming, stage, ".owner.json")));
    assert.ok(owner);
    assert.equal(ownerAlive(owner), false);
  }
  const published = new Map<string, string>();
  const runs = join(base, "runs");
  for (const id of readdirSync(runs)) {
    const m = manifestFor(base, id);
    assert.ok(m);
    const name = m.actor.agentRunId;
    if (name !== undefined) {
      assert.ok(!published.has(name), name);
      published.set(name, id);
    }
  }
  for (const id of [f.anchor, ...committed, ...pins(base).flatMap((p) => p.runIds)])
    assert.ok(manifestFor(base, id));
  for (const [id, step] of victims) {
    if (["linked", "published", "indexed"].includes(step))
      assert.ok(published.has("key-" + id), step);
  }
  const expected = new Set<string>();
  for (let i = 0; i < writers; i++) {
    const first = await put(repo, f.dir, i, true);
    const before = published.get("key-" + i);
    if (before !== undefined) assert.equal(first.runId, before);
    assert.equal((await put(repo, f.dir, i, true)).runId, first.runId);
    expected.add(first.runId);
  }
  assert.equal(expected.size, writers);
  const ids = readdirSync(runs);
  // Only the interrupted keyless put lacks a receipt that can reclaim its stage.
  assert.equal(readdirSync(incoming).length, victims.size === 0 ? 0 : 1);
  assert.equal(ids.length, 1 + 2 * writers - victims.size);
  const linked = await repo.query({ changeRequest: "pr-402", limit: 500 });
  assert.deepEqual(
    new Set(linked.runs.map((r) => r.runId)),
    new Set(committed.filter((id) => !expected.has(id))),
  );
  const active = pins(base);
  assert.equal(active.length, writers);
  assert.deepEqual(new Set(active.flatMap((p) => p.runIds)), expected);
  let bytes = 0;
  for (const id of ids) {
    const m = manifestFor(base, id);
    assert.ok(m);
    assert.ok((await repo.verify(id)).valid, id);
    assert.equal(m.dedupMode, "hardlink");
    for (const file of m.files) {
      const payload = statSync(join(runs, id, "files", file.path), { bigint: true });
      const blob = statSync(join(base, "blobs/sha256", file.sha256.slice(0, 2), file.sha256), {
        bigint: true,
      });
      assert.equal(payload.ino, blob.ino);
      bytes += Number(payload.size);
    }
  }
  checkLinks(base);
  const size = await repo.size({ refresh: true });
  const status = readRecord(join(base, "status.json"));
  for (const report of [size, status]) {
    assert.equal(report?.runs, ids.length);
    assert.equal(report.logicalBytes, bytes);
  }
  assert.deepEqual(
    new Set((await repo.query({ changeRequest, limit: 500 })).runs.map((r) => r.runId)),
    new Set(ids),
  );
  return ids.length;
}

for (const writers of long ? [32, 128] : [8]) {
  void test("evidence contention and SIGKILL recovery with " + writers + " writers", async (t) => {
    const temp = tmpdir();
    if (long)
      assert.notEqual(statfsSync(temp).type, 0x01021994, "Set TMPDIR to a disk-backed directory.");
    const end = Date.now() + 60000;
    for (let round = 0; round < 24; round++) {
      const dir = mkdtempSync(join(temp, "stress-"));
      try {
        const repo = fixture(dir, writers);
        const anchor = await repo.putFiles({ producer: "anchor", changeRequest }, ["proof"]);
        const f = { dir, repo: repo.repo, anchor: anchor.runId };
        const seed = 401 + round;
        const chaos = round % 2 === 1;
        const { committed, victims, failures } = await race(f, writers, chaos, seed);
        const runs = await audit(f, writers, committed, victims);
        if (long || process.env.SWARMREADY_STRESS_REPORT === "1")
          t.diagnostic(JSON.stringify({ writers, seed, runs, kills: victims.size, failures }));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      if (round % 2 === 1 && (!long || Date.now() >= end)) break;
    }
  });
}
