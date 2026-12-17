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

import { ownerAlive, parseOwner, readRecord, ToolError } from "../shared/index.ts";
import { changeRequest, put, store, type Fixture } from "../test/stress-actor.ts";
import { pins } from "./query.ts";
import { manifestFor } from "./records.ts";

const long = process.env.SWARMREADY_STRESS === "1";
const firstSeed = 401;
const maxRounds = 24;

function errorSummary(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const code = error instanceof ToolError ? error.code + " " : "";
  return code + message.split(/\r?\n/u, 1)[0];
}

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

function planRace(writers: number, chaos: boolean, seed: number) {
  let state = seed;
  function random(n: number) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * n);
  }
  const victims = new Map<number, string>();
  if (chaos) {
    const pool = Array.from({ length: writers }, (_, i) => i);
    const checkpoints = ["stage", "manifest", "day", "indexed"] as const;
    const points = ["linked", "published", "timer", ...checkpoints];
    // Cover each checkpoint even in CI. Keep sampling extras for the widest race.
    while (points.length < 3 + Math.floor(writers / 8))
      points.push(checkpoints[random(checkpoints.length)] ?? "stage");
    for (const point of points) {
      const [victim] = pool.splice(random(pool.length), 1);
      assert.ok(victim !== undefined, "kill points fit the writer pool");
      victims.set(victim, point);
    }
  }
  return { victims, timerDelay: random(6) };
}

async function race(
  f: Fixture,
  writers: number,
  { victims, timerDelay }: ReturnType<typeof planRace>,
) {
  const notices: Record<string, number> = {};
  const committed: string[] = [];
  const children = [];
  try {
    for (let id = 0; id < writers + 1; id++) {
      const kill = victims.get(id);
      const child = fork(new URL("../test/stress-actor.ts", import.meta.url), [], {
        execArgv: [],
        timeout: 60000,
        stdio: ["ignore", "ignore", "pipe", "ipc"],
      });
      const job = { ...f, id, role: id === writers ? "reader" : "writer", kill };
      let stderr = "";
      child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
        stderr += chunk;
      });
      let ready = false;
      let result = false;
      child.on("message", (msg: string | { ids: string[] }) => {
        if (msg === "ready") ready = true;
        else if (msg === "timer") setTimeout(() => child.kill("SIGKILL"), timerDelay);
        else if (typeof msg === "string") notices[msg] = (notices[msg] ?? 0) + 1;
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
        error: () => stderr.split(/\r?\n/u).find((line) => /^\w*Error(?: \[|:)/u.test(line)),
      });
    }
    await Promise.all(children.map((c) => c.started));
    for (const { child, job } of children) if (child.connected) child.send(job);
    for (const { job, closed, ok, error } of children) {
      const outcome: unknown[] = await closed;
      const actor = `${job.role} ${job.id}${job.kill === undefined ? "" : " at " + job.kill}`;
      const detail = error();
      assert.deepEqual(
        outcome,
        job.kill !== undefined ? [null, "SIGKILL"] : [0, null],
        `${actor} exited as expected (actual ${JSON.stringify(outcome)})${detail === undefined ? "" : ": " + detail}`,
      );
      if (job.kill === undefined) assert.ok(ok(), `${actor} reported readiness and results`);
    }
    return { committed, notices };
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
    assert.equal(Number(blob.nlink), counts.get(blob.ino), `hardlink count for blob ${file.name}`);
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
  assert.equal(stages.length, victims.size, "one abandoned stage per victim before recovery");
  for (const stage of stages) {
    const owner = parseOwner(readRecord(join(incoming, stage, ".owner.json")));
    assert.ok(owner, `stage ${stage} has an owner record`);
    assert.equal(ownerAlive(owner), false, `stage ${stage} owner is dead`);
  }
  const published = new Map<string, string>();
  const runs = join(base, "runs");
  for (const id of readdirSync(runs)) {
    const m = manifestFor(base, id);
    assert.ok(m, `run ${id} has a readable manifest`);
    const name = m.actor.agentRunId;
    if (name !== undefined) {
      assert.ok(!published.has(name), `only one published run for ${name}`);
      published.set(name, id);
    }
  }
  for (const id of [f.anchor, ...committed, ...pins(base).flatMap((p) => p.runIds)])
    assert.ok(manifestFor(base, id), `anchor, committed or pinned run ${id} is present`);
  for (const [id, step] of victims) {
    if (["linked", "published", "indexed"].includes(step))
      assert.ok(published.has("key-" + id), `victim ${id} at ${step} published its keyed run`);
  }
  const keyed = new Map<string, string>();
  for (let i = 0; i < writers; i++) {
    const agentRunId = "key-" + i;
    try {
      const first = await put(repo, f.dir, i, true);
      const before = published.get(agentRunId);
      if (before !== undefined) assert.equal(first.runId, before, "published run keeps its ID");
      assert.equal((await put(repo, f.dir, i, true)).runId, first.runId, "replay keeps its ID");
      keyed.set(agentRunId, first.runId);
    } catch (error) {
      throw new Error(`keyed recovery for ${agentRunId}: ${errorSummary(error)}`);
    }
  }
  const expected = new Set(keyed.values());
  assert.equal(expected.size, writers, "one distinct keyed run per writer");
  const ids = readdirSync(runs);
  // Only the interrupted keyless put lacks a receipt that can reclaim its stage.
  assert.equal(
    readdirSync(incoming).length,
    victims.size === 0 ? 0 : 1,
    "recovery removes keyed stages and leaves only the interrupted keyless stage",
  );
  assert.equal(ids.length, 1 + 2 * writers - victims.size, "total published runs after recovery");
  const produced = await repo.query({ producer: "stress", limit: 500 });
  assert.deepEqual(
    new Set(produced.runs.map((run) => run.runId)),
    new Set(ids.filter((id) => id !== f.anchor)),
    "producer index contains every writer run after recovery",
  );
  for (const [agentRunId, runId] of keyed) {
    const matches = await repo.query({ agentRunId, limit: 500 });
    assert.deepEqual(
      matches.runs.map((run) => run.runId),
      [runId],
      `agent index for ${agentRunId}`,
    );
  }
  const linked = await repo.query({ changeRequest: "pr-402", limit: 500 });
  assert.deepEqual(
    new Set(linked.runs.map((r) => r.runId)),
    new Set(committed.filter((id) => !expected.has(id))),
    "secondary change-request index contains every committed keyless run",
  );
  const active = pins(base);
  assert.equal(active.length, writers, "one active pin per writer");
  assert.deepEqual(
    new Set(active.flatMap((p) => p.runIds)),
    expected,
    "active pins cover keyed runs",
  );
  let bytes = 0;
  for (const id of ids) {
    const m = manifestFor(base, id);
    assert.ok(m, `run ${id} has a readable manifest`);
    assert.ok((await repo.verify(id)).valid, `run ${id} passes payload verification`);
    assert.equal(m.dedupMode, "hardlink", `run ${id} declares hardlink deduplication`);
    for (const file of m.files) {
      const payload = statSync(join(runs, id, "files", file.path), { bigint: true });
      const blob = statSync(join(base, "blobs/sha256", file.sha256.slice(0, 2), file.sha256), {
        bigint: true,
      });
      assert.equal(payload.ino, blob.ino, `run ${id} payload ${file.path} shares the blob inode`);
      bytes += Number(payload.size);
    }
  }
  checkLinks(base);
  const size = await repo.size({ refresh: true });
  const status = readRecord(join(base, "status.json"));
  for (const [source, report] of [
    ["size --refresh", size],
    ["status.json", status],
  ] as const) {
    assert.equal(report?.runs, ids.length, `${source} run count matches disk`);
    assert.equal(report.logicalBytes, bytes, `${source} logical bytes match disk`);
  }
  assert.deepEqual(
    new Set((await repo.query({ changeRequest, limit: 500 })).runs.map((r) => r.runId)),
    new Set(ids),
    "initial change-request index contains all runs",
  );
  return ids.length;
}

for (const writers of long ? [32, 128] : [8]) {
  void test("evidence contention and SIGKILL recovery with " + writers + " writers", async (t) => {
    const temp = tmpdir();
    if (long)
      assert.notEqual(statfsSync(temp).type, 0x01021994, "Set TMPDIR to a disk-backed directory.");
    const replay = process.env.SWARMREADY_STRESS_SEED;
    const start = replay === undefined ? 0 : Number(replay) - firstSeed;
    assert.ok(
      Number.isInteger(start) && start >= 0 && start < maxRounds,
      `Set SWARMREADY_STRESS_SEED to an integer from ${firstSeed} to ${firstSeed + maxRounds - 1}.`,
    );
    const end = Date.now() + 60000;
    for (let round = start; round < maxRounds; round++) {
      const seed = firstSeed + round;
      const chaos = round % 2 === 1;
      const plan = planRace(writers, chaos, seed);
      const victims = Object.fromEntries(plan.victims);
      const context = { writers, seed, round, chaos, victims };
      try {
        const dir = mkdtempSync(join(temp, "stress-"));
        try {
          const repo = fixture(dir, writers);
          const anchor = await repo.putFiles({ producer: "anchor", changeRequest }, ["proof"]);
          const f = { dir, repo: repo.repo, anchor: anchor.runId };
          const { committed, notices } = await race(f, writers, plan);
          const runs = await audit(f, writers, committed, plan.victims);
          if (long || process.env.SWARMREADY_STRESS_REPORT === "1")
            t.diagnostic(
              JSON.stringify({ writers, seed, runs, kills: plan.victims.size, notices }),
            );
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      } catch (error) {
        const flags = long ? "SWARMREADY_STRESS=1 " : "";
        const cmd = `pnpm --filter @swarm-ax/swarmready-tools exec node --test --test-name-pattern='with ${writers} writers' src/evidence/stress.process.test.ts`;
        const failure = new Error(
          `${JSON.stringify(context)} ${errorSummary(error)} | Reproduce with ${flags}SWARMREADY_STRESS_SEED=${seed} ${cmd}`,
        );
        // The invariant and replay command are more useful than an assertion diff or stack.
        delete failure.stack;
        throw failure;
      }
      if (replay !== undefined || (chaos && (!long || Date.now() >= end))) break;
    }
  });
}
