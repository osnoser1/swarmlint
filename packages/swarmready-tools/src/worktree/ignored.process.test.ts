import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  lstatSync,
  lutimesSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { createEvidenceStore, type EvidenceRef, type Retention } from "../evidence/index.ts";
import { isolateEvidenceConfig } from "../test/evidence-env.ts";
import { childProcess, execFileSync, inspectGit, testGit } from "../test/worktree-process.ts";
import { run } from "../tools/worktree.ts";
import { exported, missingStore } from "./export-proof.ts";
import type { EvidenceAdapter } from "./export-proof.ts";
import type { Options } from "./gate.ts";
import { gate as processGate } from "./gates/checkout-process.ts";
import { inspectIgnored } from "./gates/ignored.ts";
import { programPath, requireProgram } from "./git-program.ts";
import { inventory } from "./inventory.ts";

isolateEvidenceConfig();
function fixture(t: TestContext) {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "ignored-")));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const topic = join(repo, "topic");
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git("init", "-b", "main");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@localhost",
    "commit",
    "--allow-empty",
    "-m",
    "Initial",
  );
  git("worktree", "add", "-b", "topic", topic);
  writeFileSync(join(repo, ".git/info/exclude"), "cache/\n.env\nlink\n");
  mkdirSync(join(topic, "cache"));
  const options: Options = {
    processes: () => [],
    repo,
    cwd: repo,
    minIdleHours: 0,
    defaultBranch: "main",
    refs: [],
    patterns: [],
    ignored: { classifyCommand: "project classify", exportCommand: "project export" },
  };
  async function inspect() {
    const row = (await inventory(options)).find((r) => r.path === topic);
    assert.ok(row);
    assert.equal(row.verdict, "keep");
    return row;
  }
  // Exercise the listing even when an earlier tree gate already keeps the checkout.
  async function listing() {
    return inspectIgnored(topic, inspectGit, options, topic, join(repo, ".git/worktrees/topic"));
  }
  const file = join(topic, "cache", "artifact");
  return { repo, topic, listing, file, options, inspect, git, head: git("rev-parse", "HEAD") };
}

void test("WL-disposable-ignored", async (t) => {
  const { repo, topic, file, options, inspect } = fixture(t);
  writeFileSync(file, "cache");
  utimesSync(file, 1, 1);
  const snapshot = () =>
    [topic, join(repo, ".git/worktrees/topic")].flatMap((root) =>
      [
        root,
        ...readdirSync(root, { recursive: true, encoding: "utf8" }).map((p) => join(root, p)),
      ].map((p) => [p, lstatSync(p, { bigint: true }).ctimeNs]),
    );
  const before = snapshot();
  options.ignored = { disposable: ["cache/*"] };
  assert.equal((await inspect()).reason, "unknown-orchestration-owner");
  options.ignored.copiedConfig = ["cache/artifact"];
  assert.equal((await inspect()).reason, "ambiguous-ignored");
  assert.deepEqual(snapshot(), before);
  t.mock.method(processGate, "check", () => undefined);
  const rows = await run([
    "inventory",
    "--repo-dir",
    repo,
    "--min-idle-hours",
    "0",
    "--default-branch",
    "main",
    "--ignored-disposable",
    "cache/*",
    "--ignored-evidence",
    "cache/*",
    "--export-command",
    "project export",
  ]);
  assert.match(JSON.stringify(rows), /project export/u);
});

void test("WL-unknown-ignored-limit", async (t) => {
  const { topic, file, options, inspect } = fixture(t);
  writeFileSync(file, "");
  assert.equal((await inspect()).next, "project classify");
  const retry = await run([
    "inventory",
    "--repo-dir",
    options.repo,
    "--unknown-ignored-bytes",
    "0",
    "--ignored-evidence",
    "cache/*",
    "--classify-command",
    "project classify",
  ]);
  assert.match(
    JSON.stringify(retry),
    /--ignored-evidence 'cache\/\*' --unknown-ignored-bytes 0 --classify-command 'project classify'/u,
  );
  await assert.rejects(run(["inventory", "--unknown-ignored-bytes", "-1"]), /Invalid worktree/u);
  options.ignored = { unknownBytes: 0 };
  assert.equal((await inspect()).reason, "unknown-orchestration-owner");
  options.ignored = { unknownBytes: 3 };
  writeFileSync(file, "1234");
  assert.equal((await inspect()).reason, "unknown-ignored-limit");
  writeFileSync(file, "123");
  assert.equal((await inspect()).reason, "unknown-orchestration-owner");
  writeFileSync(join(topic, "cache", "second\nfile"), "4");
  assert.equal((await inspect()).reason, "unknown-ignored-limit");
});

void test("WL-copied-ignored-config", async (t) => {
  const { repo, topic, options, inspect } = fixture(t);
  writeFileSync(join(repo, ".env"), "VALUE=private-fixture-value");
  const dest = join(topic, ".env");
  copyFileSync(join(repo, ".env"), dest);
  utimesSync(dest, 1, 1);
  assert.equal((await inspect()).reason, "unknown-ignored-limit");
  assert.doesNotMatch(JSON.stringify(await inspect()), /private-fixture-value/u);
  assert.doesNotMatch(
    JSON.stringify(await run(["inventory", "--repo-dir", repo, "--default-branch", "main"], false)),
    /private-fixture-value/u,
  );
  options.ignored = { copiedConfig: [".env"] };
  const row = await inspect();
  assert.equal(row.reason, "unknown-orchestration-owner");
  assert.doesNotMatch(JSON.stringify(row), /private-fixture-value/u);
});

void test("WL-ignored-external-symlink", async (t) => {
  const { repo, topic, options, inspect } = fixture(t);
  const link = join(topic, "link");
  const external = join(repo, "outside");
  mkdirSync(external);
  writeFileSync(join(external, "data"), "x".repeat(2048));
  symlinkSync(external, link);
  lutimesSync(link, 1, 1);
  const before = lstatSync(join(external, "data"));
  const size = lstatSync(link).size;
  options.ignored = { unknownBytes: size - 1 };
  assert.equal((await inspect()).reason, "unknown-ignored-limit");
  options.ignored.unknownBytes = size;
  assert.equal((await inspect()).reason, "unknown-orchestration-owner");
  options.ignored = { disposable: ["link"] };
  assert.equal((await inspect()).reason, "unknown-orchestration-owner");
  options.ignored.evidence = ["link"];
  assert.equal((await inspect()).reason, "evidence-export-proof");
  const after = lstatSync(join(external, "data"));
  assert.equal(after.ctimeMs, before.ctimeMs);
  assert.equal(after.mtimeMs, before.mtimeMs);
  assert.equal(readFileSync(join(external, "data"), "utf8").length, 2048);
});

void test("WL-evidence-export-proof", async (t) => {
  const { repo, topic, file, head, options, inspect } = fixture(t);
  writeFileSync(file, "abc");
  options.ignored = {
    ...options.ignored,
    evidence: ["cache/*"],
    disposable: ["cache/*"],
    copiedConfig: ["cache/*"],
    unknownBytes: 100,
  };
  assert.equal((await inspect()).next, "project export");
  const sha256 = createHash("sha256").update("abc").digest("hex");
  const ref: EvidenceRef = {
    version: 1,
    repo: "example.org/team/project",
    runId: "run",
    path: "stored/artifact",
    sha256,
    headSha: head,
  };
  let sourcePath = "cache/artifact";
  let candidate = ref;
  let verified = ref;
  const retention: Retention = {
    pins: [],
    changeRequest: "open",
    earliestPruneAt: "2099-01-01T00:00:00.000Z",
  };
  const store: EvidenceAdapter = {
    findRefs: async (query) =>
      query.worktree === topic &&
      query.path === sourcePath &&
      query.headSha === undefined &&
      query.sha256 === sha256
        ? [candidate]
        : [],
    verifyRef: async () => ({ ok: true, ref: verified, bytes: 3, retention }),
  };
  const root = join(repo, "store");
  mkdirSync(root);
  const proof = { store, root, repo: ref.repo, now: () => 1000, neededUntil: 3000 };
  options.proof = proof;
  const blocked = async () => assert.equal((await inspect()).reason, "evidence-export-proof");
  await blocked();
  for (const time of [500, 2000, 3000]) {
    retention.pins = [{ pinId: "pin", expiresAt: new Date(time).toISOString() }];
    await blocked();
  }
  retention.pins = [{ pinId: "pin", expiresAt: new Date(3001).toISOString() }];
  assert.equal((await inspect()).reason, "unknown-orchestration-owner");
  proof.neededUntil = 999;
  await blocked();
  proof.neededUntil = 3000;
  proof.repo = "";
  candidate = verified = { ...ref, repo: "" };
  await blocked();
  proof.repo = ref.repo;
  candidate = verified = ref;
  const goodVerify = store.verifyRef.bind(store);
  store.verifyRef = async () => ({ ok: true, ref, bytes: 4, retention });
  await blocked();
  store.verifyRef = goodVerify;
  const reads = t.mock.method(fs, "readSync");
  syncBuiltinESMExports();
  try {
    assert.equal(
      await exported(proof, topic, "cache/artifact", 4, join(repo, ".git/worktrees/topic")),
      false,
    );
    assert.equal(reads.mock.callCount(), 0);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  sourcePath = "cache/other";
  await blocked();
  sourcePath = "cache/artifact";
  for (const mismatch of [{ sha256: "0".repeat(64) }, { repo: "other" }, { path: "../local" }]) {
    candidate = { ...ref, ...mismatch };
    verified = candidate;
    await blocked();
  }
  candidate = ref;
  verified = { ...ref, path: "wrong" };
  await blocked();
  verified = { ...ref, headSha: "f".repeat(40) };
  await blocked();
  verified = ref;
  retention.pins = [{ pinId: "   ", expiresAt: null }];
  await blocked();
  retention.pins = [{ pinId: "pin", expiresAt: null }];
  proof.root = join(topic, "cache");
  await blocked();
  proof.root = root;
  retention.pins = [{ pinId: "pin", expiresAt: null }];
  assert.equal((await inspect()).reason, "unknown-orchestration-owner");
  const verify = store.verifyRef.bind(store);
  store.verifyRef = missingStore.verifyRef.bind(missingStore);
  assert.deepEqual(await store.verifyRef(ref), { ok: false, ref, reason: "run-not-found" });
  await blocked();
  store.verifyRef = () => Promise.reject(new Error("sensitive store details"));
  await blocked();
  store.verifyRef = verify;
  writeFileSync(file, "xyz");
  await blocked();
});

void test(
  "WL-unknown-ignored-limit and WL-evidence-export-proof reject an unreadable directory",
  { skip: process.getuid?.() === 0 },
  async (t) => {
    const { topic, options, listing } = fixture(t);
    const locked = join(topic, "cache", "locked");
    mkdirSync(locked);
    writeFileSync(join(locked, "trace"), "data");
    chmodSync(locked, 0);
    try {
      assert.equal((await listing())?.reason, "ignored-inspection-failed");
      options.ignored = { evidence: ["cache/locked/*"] };
      assert.equal((await listing())?.reason, "ignored-inspection-failed");
    } finally {
      chmodSync(locked, 0o700);
    }
  },
);

void test("WL-evidence-export-proof follows the exporting checkout across commits", async (t) => {
  const { repo, topic, file, options, git } = fixture(t);
  const other = join(repo, "other");
  git("worktree", "add", "-b", "other", other);
  mkdirSync(join(other, "cache"));
  writeFileSync(file, "abc");
  writeFileSync(join(other, "cache/artifact"), "abc");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "proof-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const host = createEvidenceStore({
    root,
    quotas: { diskHeadroomBytes: 0 },
    policy: {
      inspectPath() {},
      inspector() {
        return { update() {}, finish() {} };
      },
    },
  });
  const store = host.openRepo({ worktree: topic });
  const saved = await store.putFiles({ base: topic, producer: "proof" }, ["cache/artifact"]);
  await store.pin({ runIds: [saved.runId], ref: "proof", reason: "retain export", days: null });
  options.ignored = { evidence: ["cache/*"] };
  options.proof = { store, root, repo: store.repo, now: () => 1000, neededUntil: 3000 };
  const reasons = async () =>
    (await inventory(options)).filter((row) => row.path !== repo).map((row) => row.reason);
  const initial = await reasons();
  git(
    "-C",
    topic,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@localhost",
    "commit",
    "--allow-empty",
    "-m",
    "Later",
  );
  const later = await reasons();
  assert.deepEqual(
    [initial, later],
    Array(2).fill(["evidence-export-proof", "unknown-orchestration-owner"]),
  );
});

void test("WL-disposable-ignored skips a large tree and stops at the first unknown file", async (t) => {
  const { topic, options, listing } = fixture(t);
  for (let i = 0; i < 1024; i++) writeFileSync(join(topic, "cache", String(i)), "abc");
  const stats = t.mock.method(fs, "lstatSync");
  const opens = t.mock.method(fs, "openSync");
  syncBuiltinESMExports();
  try {
    for (const policy of [{ disposable: ["cache/*"] }, {}, { unknownBytes: 2 }]) {
      options.ignored = policy;
      stats.mock.resetCalls();
      assert.equal(
        (await listing())?.reason,
        "disposable" in policy ? undefined : "unknown-ignored-limit",
      );
      assert.ok(stats.mock.callCount() < 20);
    }
    options.ignored = { disposable: ["cache/*"], evidence: ["cache/999"] };
    opens.mock.resetCalls();
    const row = await listing();
    assert.ok(row);
    assert.equal(row.reason, "evidence-export-proof");
    assert.equal(
      opens.mock.calls.some((call) => call.arguments[0] === join(topic, "cache/999")),
      false,
    );
    assert.match(row.next, /help worktree/u);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

void test("WL-unknown-ignored-limit ignores personal excludes and includes mixed directories", async (t) => {
  const { repo, topic, options, git, listing } = fixture(t);
  const exclude = join(repo, "personal");
  writeFileSync(exclude, "personal.txt\n");
  git("config", "core.excludesFile", exclude);
  writeFileSync(join(topic, "personal.txt"), "private");
  assert.equal((await listing())?.reason, undefined);
  mkdirSync(join(topic, "mixed"));
  writeFileSync(join(topic, "mixed", ".env"), "abcd");
  writeFileSync(join(topic, "mixed", "visible"), "x");
  options.ignored = { unknownBytes: 3 };
  const row = await listing();
  assert.ok(row);
  assert.equal(row.reason, "unknown-ignored-limit");
  assert.doesNotMatch(row.next, /od -An/u);
  options.ignored.unknownBytes = 4;
  assert.equal((await listing())?.reason, undefined);
});

void test("WL-unknown-ignored-limit rejects Git warnings even with exit code zero", async (t) => {
  const { topic, listing } = fixture(t);
  symlinkSync("/dev/null", join(topic, ".gitignore"));
  assert.equal((await listing())?.reason, "ignored-inspection-failed");
});

void test("WL-unknown-ignored-limit keeps a failed or late ignored listing", async (t) => {
  const { options, topic } = fixture(t);
  let elapsed = 0;
  options.monotonic = () => elapsed;
  for (const delay of [1999, 2000, 2001, Infinity]) {
    elapsed = 0;
    const rows = await inventory(options, (cwd, args, ceiling) => {
      if (!args.includes("--ignored")) return inspectGit(cwd, args, ceiling);
      assert.equal(cwd, topic);
      assert.equal(ceiling, options.repo);
      if (!Number.isFinite(delay)) throw new Error("Listing failed");
      elapsed = delay;
      return Buffer.alloc(0);
    });
    const row = rows.find((item) => item.path === topic);
    assert.equal(row?.verdict, "keep");
    assert.equal(
      row.reason,
      delay < 2000 ? "unknown-orchestration-owner" : "ignored-inspection-failed",
    );
  }
});

void test("WL-unknown-ignored-limit rejects incomplete output from the selected Git", async (t) => {
  const { listing } = fixture(t);
  const git = programPath(requireProgram(testGit()));
  for (const failure of [
    { error: new Error("timeout") },
    { status: 1 },
    { status: null, signal: "SIGKILL" },
  ]) {
    const launch = t.mock.method(childProcess, "spawnSync", () => ({
      stdout: Buffer.alloc(0),
      stderr: Buffer.alloc(0),
      status: 0,
      ...failure,
    }));
    syncBuiltinESMExports();
    try {
      assert.equal((await listing())?.reason, "ignored-inspection-failed");
      const args = launch.mock.calls[0]?.arguments;
      assert.ok(args);
      assert.equal(args[0], git);
      const options = args[2];
      assert.equal(options?.timeout, 2000);
      assert.equal(options.killSignal, "SIGKILL");
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
  }
});

void test("WL-disposable-ignored rejects an invalid API policy before pruning", async (t) => {
  const { file, options, inspect } = fixture(t);
  writeFileSync(file, Buffer.alloc(10240));
  for (const disposable of [[""], ["cache/*", ""], ["*"], ["cache/*/file"]]) {
    options.ignored = { disposable };
    const row = await inspect();
    assert.equal(row.reason, "ignored-inspection-failed");
    assert.match(row.next, /--ignored-disposable/u);
  }
});

for (const source of [".git/info/exclude", ".gitignore"])
  void test("WL-unknown-ignored-limit catches new work hidden by * in " + source, async (t) => {
    const { repo, topic, inspect, options } = fixture(t);
    writeFileSync(join(topic, "new-work"), "valuable");
    assert.equal((await inspect()).reason, "untracked-files");
    writeFileSync(join(source === ".gitignore" ? topic : repo, source), "*\n");
    options.ignored = { unknownBytes: 2 };
    assert.equal((await inspect()).reason, "unknown-ignored-limit");
  });

void test("WL-unknown-ignored-limit rejects truncated listings, nested Git and undecodable names", async (t) => {
  const { topic, options, listing } = fixture(t);
  const row = await inspectIgnored(topic, () => Buffer.from("cache/"), options, topic, undefined);
  assert.equal(row?.reason, "ignored-inspection-failed");
  options.ignored = { unknownBytes: 100 };
  for (const name of [Buffer.from(".git"), Buffer.from([255])]) {
    // Without the decoding guard, lstat would silently inspect this alias twice.
    if (name[0] === 255) writeFileSync(join(topic, "cache", "\uFFFD"), "");
    const file = Buffer.concat([Buffer.from(join(topic, "cache") + "/"), name]);
    writeFileSync(file, "");
    assert.equal((await listing())?.reason, "ignored-inspection-failed");
    rmSync(file);
  }
});

void test("WL-evidence-export-proof rejects an external adapter rooted in the Git admin directory", async (t) => {
  const { repo, file, options, inspect } = fixture(t);
  writeFileSync(file, "abc");
  const root = join(repo, ".git/worktrees/topic");
  const nested = join(root, "store");
  mkdirSync(nested);
  const alias = join(repo, "alias");
  symlinkSync(nested, alias);
  options.ignored = { evidence: ["cache/*"] };
  options.proof = {
    root,
    repo: "fixture",
    now: () => 0,
    neededUntil: 1,
    store: {
      findRefs: async ({ sha256 }) => [
        { version: 1, repo: "fixture", runId: "run", path: "stored", sha256: sha256 ?? "" },
      ],
      verifyRef: async (ref) => ({
        ok: true,
        ref,
        bytes: 3,
        retention: {
          pins: [{ pinId: "p", expiresAt: null }],
          changeRequest: null,
          earliestPruneAt: null,
        },
      }),
    },
  };
  for (const path of [root, nested, alias]) {
    options.proof.root = path;
    assert.equal((await inspect()).reason, "evidence-export-proof");
  }
  options.proof.root = repo;
  assert.equal((await inspect()).reason, "unknown-orchestration-owner");
});

void test("WL-evidence-export-proof never opens a symlink to exported bytes", async (t) => {
  const { repo, topic, file, options, listing } = fixture(t);
  writeFileSync(file, "abc");
  const link = join(topic, "link");
  symlinkSync(file, link);
  options.ignored = { evidence: ["link"], disposable: ["cache/*"] };
  options.proof = {
    root: repo,
    repo: "fixture",
    now: () => 0,
    neededUntil: 1,
    store: { ...missingStore },
  };
  const opens = t.mock.method(fs, "openSync");
  syncBuiltinESMExports();
  try {
    assert.equal((await listing())?.reason, "evidence-export-proof");
    assert.equal(
      opens.mock.calls.some((call) => call.arguments[0] === link),
      false,
    );
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

for (const delay of [2000, 2001]) {
  void test("WL-unknown-ignored-limit stops the directory walk at " + delay, async (t) => {
    const { file, options, listing } = fixture(t);
    writeFileSync(file, "abc");
    const stats = t.mock.method(fs, "lstatSync");
    syncBuiltinESMExports();
    try {
      options.ignored = { unknownBytes: 10 };
      options.monotonic = () => (stats.mock.callCount() ? delay : 0);
      assert.equal((await listing())?.reason, "ignored-inspection-failed");
      assert.equal(stats.mock.callCount(), 1);
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
  });

  void test("WL-evidence-export-proof stops hashing between blocks at " + delay, async (t) => {
    const { repo, file, options, listing } = fixture(t);
    writeFileSync(file, Buffer.alloc(131072));
    options.ignored = { evidence: ["cache/*"] };
    options.proof = {
      root: repo,
      repo: "fixture",
      now: () => 0,
      neededUntil: 1,
      store: { ...missingStore },
    };
    const reads = t.mock.method(fs, "readSync");
    syncBuiltinESMExports();
    try {
      options.monotonic = () => (reads.mock.callCount() ? delay : 0);
      assert.equal((await listing())?.reason, "ignored-inspection-failed");
      assert.equal(reads.mock.callCount(), 1);
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
  });
}
