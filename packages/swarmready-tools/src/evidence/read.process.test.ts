import assert from "node:assert/strict";
import { execFileSync, execFile } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";

import { currentOwner, fingerprint } from "../shared/index.ts";
import { createEvidenceStore, type EvidenceRef } from "./index.ts";
import { makeStore } from "./store.ts";

delete process.env.AGENT_EVIDENCE_ROOT;
process.env.AGENT_EVIDENCE_NO_BACKGROUND_PRUNE = "1";
function fixture(t: TestContext) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "read-")));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, "store");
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
  const host = createEvidenceStore(config);
  const repo = host.openRepo("example/repo");
  const base = join(root, "v2", repo.repo);
  const write = (producer = "test") =>
    repo.withDurableRun({ producer, actor: { agentRunId: "actor" } }, async ({ dir }) => {
      mkdirSync(join(dir, "sub"));
      writeFileSync(join(dir, "sub/file"), "data");
    });
  return { temp, root, config, host, repo, base, write };
}

void test("list reads only selected pointers, intersects indexes and pages by descending ID", async (t) => {
  const { config, write } = fixture(t);
  const ids = [(await write()).runId, (await write()).runId].sort().reverse();
  for (let i = 0; i < 9; i++) await write("other");
  const reads: string[] = [];
  const repo = makeStore(config, { onPointer: (path) => reads.push(path) }).openRepo(
    "example/repo",
  );
  const page = await repo.query({ producer: "test", agentRunId: "actor", limit: 1 });
  assert.equal(reads.length, 2);
  assert.equal(page.nextCursor, ids[0]);
  assert.deepEqual(
    (await repo.query({ producer: "test", cursor: page.nextCursor })).runs.map((r) => r.runId),
    ids.slice(1),
  );
  assert.equal(reads.length, 3);
});

void test("verify checks both links and canonical blobs and extract refuses unsafe paths", async (t) => {
  const { write, base, repo, temp, root } = fixture(t);
  const { runId, directory, manifest } = await write();
  const file = join(directory, "files/sub/file");
  const sha = fingerprint("data");
  const blob = join(base, "blobs/sha256", sha.slice(0, 2), sha);
  const out = join(temp, "out");
  assert.equal((await repo.verify(runId)).valid, true);
  await repo.extract(runId, out);
  const alias = join(temp, "alias");
  symlinkSync(temp, alias);
  await repo.extract(runId, join(alias, "nested/out"));
  assert.equal(readFileSync(join(temp, "nested/out/sub/file"), "utf8"), "data");
  symlinkSync(root, join(temp, "alias-store"));
  await assert.rejects(repo.extract(runId, join(temp, "alias-store/out")), {
    code: "EVIDENCE_INVALID_INPUT",
  });
  const copy = join(out, "sub/file");
  assert.equal(statSync(copy).mode & 0o777, 0o600);
  assert.notEqual(statSync(copy).ino, statSync(file).ino);
  if (process.getuid?.() !== 0) {
    const blocked = join(temp, "blocked");
    mkdirSync(blocked, { mode: 0o500 });
    await assert.rejects(repo.extract(runId, join(blocked, "out")), {
      code: "EVIDENCE_IO",
      nextAction: /writable directory/,
    });
  }
  await assert.rejects(repo.extract(runId, out), { code: "EVIDENCE_INVALID_INPUT" });
  await assert.rejects(repo.extract(runId, join(root, "dest")), { code: "EVIDENCE_INVALID_INPUT" });
  const dir = join(temp, "dest");
  mkdirSync(dir);
  symlinkSync(temp, join(dir, "sub"));
  await assert.rejects(repo.extract(runId, dir), { code: "EVIDENCE_INVALID_INPUT" });
  chmodSync(blob, 0o600);
  writeFileSync(blob, "evil");
  chmodSync(blob, 0o400);
  assert.equal((await repo.verify(runId)).issues[0]?.reason, "digest");
  await assert.rejects(repo.extract(runId, join(temp, "bad")), { code: "EVIDENCE_INVALID_RUN" });
  assert.equal(statSync(join(temp, "bad/sub/file"), { throwIfNoEntry: false }), undefined);
  assert.equal(readFileSync(copy, "utf8"), "data");
  writeFileSync(copy, "mine");
  chmodSync(blob, 0o600);
  writeFileSync(blob, "data");
  chmodSync(blob, 0o400);
  unlinkSync(blob);
  assert.equal((await repo.verify(runId)).issues[0]?.reason, "missing");
  const path = join(directory, "manifest.json");
  chmodSync(path, 0o600);
  writeFileSync(
    path,
    JSON.stringify({ ...manifest, files: [{ ...manifest.files[0], path: "../escape" }] }),
  );
  await assert.rejects(repo.extract(runId, dir), { code: "EVIDENCE_INVALID_RUN" });
});

void test("findRefs looks up subdirectory imports and verifyRef survives worktree removal", async (t) => {
  const { temp, host, config: fixtureConfig } = fixture(t);
  const worktree = join(temp, "checkout");
  mkdirSync(worktree);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: worktree, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git(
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
  );
  const headSha = git("rev-parse", "HEAD");
  const base = join(worktree, "nested");
  mkdirSync(base);
  writeFileSync(join(base, "report"), "hello");
  const bound = host.openRepo({ worktree });
  const run = await bound.putFiles({ base, producer: "proof" }, ["report"]);
  const path = "nested/report";
  assert.equal(run.manifest.files[0]?.sourcePath, path);
  const refs = await host.findRefs({ worktree, path });
  const ref = refs[0];
  assert.ok(ref);
  assert.equal(ref.path, "report");
  assert.deepEqual(
    await bound.findRefs({ worktree, path, headSha, sha256: fingerprint("hello") }),
    refs,
  );
  assert.deepEqual(await host.findRefs({ worktree, path, sha256: fingerprint("other") }), []);
  const other = await bound.putFiles({ base, producer: "proof" }, ["report"]);
  chmodSync(join(other.directory, "manifest.json"), 0o600);
  writeFileSync(join(other.directory, "manifest.json"), "{");
  assert.deepEqual(await host.findRefs({ worktree, path }), refs);
  rmSync(other.directory, { recursive: true });
  const live = createEvidenceStore({
    ...fixtureConfig,
    retention: { minWorktreeGoneDays: 30 },
  }).openRepo({ worktree });
  const checked = await live.verifyRef(ref);
  assert.ok(checked.ok);
  assert.equal(
    Date.parse(checked.retention.earliestPruneAt ?? ""),
    Date.parse(run.manifest.createdAt) + 14 * 86400000,
  );
  const link = {
    changeRequest: "PR-002",
    branch: "HEAD",
    runIds: [run.runId],
    state: "merged" as const,
    idempotencyKey: "link",
  };
  assert.deepEqual(await bound.linkChangeRequest(link), { linkedRunIds: [run.runId] });
  assert.deepEqual(await bound.linkChangeRequest(link), { linkedRunIds: [run.runId] });
  assert.equal((await bound.query({ changeRequest: "pr-2" })).runs.length, 1);
  const p = await bound.pin({ runIds: [run.runId], ref: "proof", reason: "audit", days: null });
  rmSync(worktree, { recursive: true });
  const result = await bound.verifyRef(ref);
  assert.ok(result.ok);
  assert.equal(result.bytes, 5);
  assert.deepEqual(result.retention, {
    pins: [{ pinId: p.pinId, expiresAt: null }],
    changeRequest: "merged",
    earliestPruneAt: null,
  });
  await bound.unpin(p.pinId);
  const later = await bound.verifyRef(ref);
  assert.ok(later.ok);
  assert.ok(
    Date.parse(later.retention.earliestPruneAt ?? "") >=
      Date.parse(run.manifest.createdAt) + 30 * 86400000,
  );
  for (const [patch, reason] of [
    [{ repo: "elsewhere" }, "repo-mismatch"],
    [{ path: "other" }, "path-not-found"],
    [{ headSha: "0".repeat(40) }, "head-mismatch"],
    [{ sha256: fingerprint("other") }, "digest"],
    [{ path: "../report" }, "invalid"],
  ] as const) {
    const changed: EvidenceRef = { ...ref, ...patch };
    assert.deepEqual(await bound.verifyRef(changed), { ok: false, ref: changed, reason });
  }
  rmSync(run.directory, { recursive: true });
  assert.deepEqual(await bound.verifyRef(ref), { ok: false, ref, reason: "run-not-found" });
});

void test("pins validate each field and retry receipts preserve the original result", async (t) => {
  const { base, write, repo } = fixture(t);
  const { runId } = await write();
  const options = { runIds: [runId], ref: "proof", reason: "keep", idempotencyKey: "pin" };
  const pin = await repo.pin(options);
  assert.deepEqual(await repo.pin(options), pin);
  await assert.rejects(repo.pin({ ...options, reason: "other" }), {
    code: "EVIDENCE_IDEMPOTENCY_MISMATCH",
  });
  const path = join(base, "pins", pin.pinId + ".json");
  for (const key of Object.keys(pin)) {
    writeFileSync(path, JSON.stringify({ ...pin, [key]: false }));
    await assert.rejects(repo.query({ pinned: true }), { code: "EVIDENCE_IO" });
    await assert.rejects(repo.unpin(pin.pinId), { code: "EVIDENCE_IO" });
  }
  writeFileSync(path, JSON.stringify(pin));
  assert.equal((await repo.query({ pinned: true })).runs.length, 1);
  const unpin = () => repo.unpin(pin.pinId, { idempotencyKey: "remove" });
  assert.deepEqual(await unpin(), await unpin());
  await assert.rejects(repo.unpin(pin.pinId), { code: "EVIDENCE_PIN_NOT_FOUND" });
  assert.equal((await repo.query({ pinned: true })).runs.length, 0);
});

void test("concurrent pin writers preserve distinct pins and share keyed receipts", async (t) => {
  const { write, root, repo, base } = fixture(t);
  const { runId } = await write();
  const source = new URL("./index.ts", import.meta.url).href;
  const child = async (key: string) => {
    const { stdout } = await promisify(execFile)(process.execPath, [
      "--input-type=module",
      "-e",
      `
 import { createEvidenceStore } from ${JSON.stringify(source)};
 const store=createEvidenceStore({root:process.argv[1],policy:{}}).openRepo("example/repo");
 try{const pin=await store.pin({runIds:[process.argv[2]],ref:"proof",reason:"keep",idempotencyKey:process.argv[3]});console.log(pin.pinId)}
 catch(e){if(e.code!=="EVIDENCE_IN_PROGRESS")throw e}
 `,
      root,
      runId,
      key,
    ]);
    return stdout.trim();
  };
  const results = await Promise.all(["a", "b", "a", "b", "a", "b"].map(child));
  const ids = new Set(results.filter(Boolean));
  assert.equal(ids.size, 2);
  assert.ok(ids.has(await child("a")));
  for (const id of ids) {
    assert.ok(statSync(join(base, "pins", id + ".json")).isFile());
    await repo.unpin(id);
  }
});

void test("size merges pending markers with snapshots exactly once and reports per repo", async (t) => {
  const { host, write, repo, base } = fixture(t);
  const first = await write();
  const path = join(base, "status-deltas", first.runId + ".json");
  const delta = readFileSync(path);
  assert.equal((await repo.size()).logicalBytes, 4);
  await repo.pin({ runIds: [first.runId], ref: "proof", reason: "keep" });
  assert.equal((await repo.size({ refresh: true })).pinnedBytes, 4);
  writeFileSync(path, delta);
  await write();
  const size = await repo.size({ byProducer: true, byAgent: true });
  assert.equal(size.logicalBytes, 8);
  assert.equal(size.byAgent?.actor?.runs, 2);
  assert.equal(size.byProducer?.test?.logicalBytes, 8);
  assert.equal((await repo.size({ since: "2100-01-01T00:00:00Z" })).runs, 0);
  const all = await host.size({ all: true });
  assert.equal(all.totals.runs, 2);
  assert.equal(all.repos[0]?.repo, repo.repo);
  writeFileSync(join(base, "status.json"), "{");
  await assert.rejects(repo.size(), { code: "EVIDENCE_IO" });
});

void test("a missing run rolls back only this attempt's links and pins", async (t) => {
  const { repo, write } = fixture(t);
  const a = await write();
  const b = await write();
  const missing = "20000101T000000Z-00000000-0000-7000-8000-000000000000-00000000";
  const changeRequest = "mr-17";
  const runIds = [a.runId, b.runId, missing];
  await repo.linkChangeRequest({ changeRequest, runIds: [a.runId] });
  await assert.rejects(repo.linkChangeRequest({ changeRequest, runIds }), {
    code: "EVIDENCE_RUN_NOT_FOUND",
  });
  assert.deepEqual(
    (await repo.query({ changeRequest })).runs.map((item) => item.runId),
    [a.runId],
  );
  await assert.rejects(repo.pin({ runIds, ref: "proof", reason: "keep" }), {
    code: "EVIDENCE_RUN_NOT_FOUND",
  });
  assert.deepEqual((await repo.query({ pinned: true })).runs, []);
  await assert.rejects(repo.verify(missing), { code: "EVIDENCE_RUN_NOT_FOUND" });
});

function interrupt(root: string, operation: string) {
  const source = new URL("./store.ts", import.meta.url).href;
  assert.throws(
    () =>
      execFileSync(process.execPath, [
        "--input-type=module",
        "-e",
        `
    import { makeStore } from ${JSON.stringify(source)};
    const stop = () => process.kill(process.pid, "SIGKILL");
    const repo = makeStore({root:process.argv[1], quotas:{diskHeadroomBytes:0},
      policy:{inspectPath(){}, inspector(){return {update(){},finish(){}}}}},
      {onLinkClaim:stop,onExtractChunk:stop}).openRepo("example/repo");
    ${operation}
  `,
        root,
      ]),
    { signal: "SIGKILL" },
  );
}

void test("retry replays a result after SIGKILL during link installation", async (t) => {
  const { root, repo } = fixture(t);
  const options = { producer: "test", pr: 7, idempotencyKey: "recover" };
  interrupt(root, `await repo.withDurableRun(${JSON.stringify(options)},async()=>42)`);
  const run = await repo.withDurableRun(options, async () => 0);
  assert.equal(run.result, 42);
  assert.deepEqual(
    (await repo.query({ changeRequest: "pr-7" })).runs.map((r) => r.runId),
    [run.runId],
  );
});

void test("a live link owner leaves a keyless put pinned with a warning", async (t) => {
  const { config, base, temp } = fixture(t);
  const repo = makeStore(config, {
    checkpoint(step) {
      if (step !== "published") return;
      const [runId] = readdirSync(join(base, "runs"));
      const dir = join(base, "link-intents");
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(
        join(dir, fingerprint(JSON.stringify(["pr-7", runId])) + ".json"),
        JSON.stringify({
          version: 1,
          owner: currentOwner(),
          changeRequest: "pr-7",
          runId,
          creates: false,
        }),
      );
    },
  }).openRepo("example/repo");
  writeFileSync(join(temp, "file"), "data");
  const run = await repo.putFiles(
    { base: temp, producer: "test", pr: 7, pin: { ref: "proof", reason: "keep" } },
    ["file"],
  );
  assert.ok(
    run.warnings.some(
      (w) => w.message.includes(run.runId) && w.message.includes(String(process.pid)),
    ),
  );
  assert.equal((await repo.query({ pinned: true })).runs[0]?.runId, run.runId);
});

void test("unreadable protection defers pruning of intact evidence", async (t) => {
  const { repo, base, write } = fixture(t);
  const { runId } = await write();
  const ref = {
    version: 1 as const,
    repo: repo.repo,
    runId,
    path: "sub/file",
    sha256: fingerprint("data"),
  };
  if (process.getuid?.() !== 0) {
    const manifest = join(base, "runs", runId, "manifest.json");
    chmodSync(manifest, 0);
    await assert.rejects(repo.verifyRef(ref), { code: "EVIDENCE_IO" });
    chmodSync(manifest, 0o400);
  }
  const pin = await repo.pin({ runIds: [(await write()).runId], ref: "proof", reason: "keep" });
  writeFileSync(join(base, "pins", pin.pinId + ".json"), "{");
  const result = await repo.verifyRef(ref);
  assert.ok(result.ok);
  assert.equal(result.retention.earliestPruneAt, null);
  await assert.rejects(repo.unpin(pin.pinId), { code: "EVIDENCE_IO", nextAction: /mv .*\.json/ });
  unlinkSync(join(base, "pins", pin.pinId + ".json"));
  await repo.linkChangeRequest({ changeRequest: "pr-7", runIds: [runId], state: "merged" });
  writeFileSync(join(base, "links/change-request/pr-7/.cr-state.json"), "{");
  const cached = await repo.verifyRef(ref);
  assert.ok(cached.ok);
  assert.equal(cached.retention.earliestPruneAt, null);
});

void test("SIGKILL during extraction leaves the destination absent", async (t) => {
  const { repo, root, temp } = fixture(t);
  const { runId } = await repo.withDurableRun({ producer: "test" }, async ({ dir }) => {
    writeFileSync(join(dir, "big"), Buffer.alloc(131072));
  });
  const dest = join(temp, "out");
  interrupt(root, `await repo.extract("${runId}",${JSON.stringify(dest)})`);
  assert.equal(statSync(dest, { throwIfNoEntry: false }), undefined);
});

void test("standalone pins use actorEnv and explicit creators take precedence", async (t) => {
  const { config, write } = fixture(t);
  const repo = createEvidenceStore({
    ...config,
    actorEnv: { agentRunId: ["SWARMREADY_TEST_ACTOR"] },
  }).openRepo("example/repo");

  const options = { runIds: [(await write()).runId], ref: "proof", reason: "keep" };
  process.env.SWARMREADY_TEST_ACTOR = "worker";
  t.after(() => {
    delete process.env.SWARMREADY_TEST_ACTOR;
  });
  assert.equal((await repo.pin(options)).createdBy, "worker");
  assert.equal((await repo.pin({ ...options, createdBy: "author" })).createdBy, "author");
});
void test("implicit Git selectors require a checkout", async (t) => {
  const { temp, root } = fixture(t);
  const source = new URL("./index.ts", import.meta.url).href;
  await promisify(execFile)(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
 import assert from "node:assert/strict";
 import {createEvidenceStore} from ${JSON.stringify(source)};
 const repo=createEvidenceStore({root:process.argv[1],policy:{}}).openRepo("example/repo");
 await assert.rejects(repo.query({branch:"HEAD"}),{code:"EVIDENCE_USAGE"});
 await assert.rejects(repo.linkChangeRequest({changeRequest:"pr-7"}),{code:"EVIDENCE_USAGE"});
 `,
      root,
    ],
    { cwd: temp, env: { ...process.env, GIT_CEILING_DIRECTORIES: temp } },
  );
});
