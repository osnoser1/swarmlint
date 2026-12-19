import assert from "node:assert/strict";
import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { execFileSync } from "../test/worktree-process.ts";
import {
  advisoryCachePath,
  advisoryMaxBytes,
  advisoryPathKey,
  advisoryRepoId,
  advisorySchemaVersion,
  advisoryUnavailableNext,
  defaultAdvisoryDir,
  defaultAdvisoryTtlSeconds,
  effectiveAdvisoryCount,
  publishAdvisoryCache,
  readAdvisoryCache,
} from "./advisory.ts";
import { isTmpPath } from "./lock-dir.ts";

function localTempBase(): string {
  for (const candidate of [
    process.env.XDG_STATE_HOME,
    process.env.RUNNER_TEMP,
    tmpdir(),
    "/var/tmp",
    homedir(),
  ]) {
    if (candidate === undefined || candidate === "") continue;
    try {
      const real = realpathSync(candidate);
      if (!isTmpPath(real)) return real;
    } catch {
      // Try next candidate.
    }
  }
  throw new Error("No writable local directory outside /tmp available for tests.");
}

function makeTempState(t: TestContext): string {
  const root = realpathSync(mkdtempSync(join(localTempBase(), "w6s5-advisory-")));
  t.after(() => {
    try {
      chmodSync(root, 0o700);
    } catch {
      // Ignore cleanup errors.
    }
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}

void test("WL-invalid-advisory-cache valid control publishes schema v1, 0600, atomic, self-excludes cwd, and honors XDG_STATE_HOME", (t) => {
  const root = makeTempState(t);
  const xdgState = join(root, "xdg-state");
  mkdirSync(xdgState, { mode: 0o700 });
  const stateDir = defaultAdvisoryDir({ XDG_STATE_HOME: xdgState, HOME: "/nonexistent" });
  assert.equal(stateDir, join(xdgState, "swarmready"));
  assert.equal(defaultAdvisoryDir({ HOME: root }), join(root, ".local", "state", "swarmready"));
  assert.equal(defaultAdvisoryDir({}), undefined);

  const commonBytes = Buffer.from("/repos/project/.git", "utf8");
  const wtA = Buffer.from("/repos/worktrees/a", "utf8");
  const wtB = Buffer.from("/repos/worktrees/b", "utf8");
  const nowMs = 1_760_000_000_000;

  const published = publishAdvisoryCache({
    commonBytes,
    eligiblePaths: [wtB, wtA, wtA],
    minIdleHours: 24,
    completeUnfilteredRun: true,
    stateDir,
    nowMs,
  });
  assert.equal(published.ok, true);
  assert.equal(published.skipped, false);

  const expectedPath = advisoryCachePath(stateDir, commonBytes);
  assert.equal(published.path, expectedPath);
  const dirStat = lstatSync(stateDir);
  assert.equal(dirStat.mode & 0o777, 0o700);
  const fileStat = lstatSync(expectedPath);
  assert.equal(fileStat.isFile(), true);
  assert.equal(fileStat.mode & 0o777, 0o600);
  assert.equal(fileStat.nlink, 1);

  const rawText = readFileSync(expectedPath, "utf8");
  assert.doesNotMatch(rawText, /\/repos\/worktrees\//u, "cache must never contain plaintext paths");
  const parsed = JSON.parse(rawText) as Record<string, unknown>;
  assert.equal(parsed.schema, advisorySchemaVersion);
  assert.equal(parsed.repo, advisoryRepoId(commonBytes));
  assert.equal(parsed.at, 1_760_000_000);
  assert.equal(parsed.observed_at, "2025-10-09T08:53:20.000Z");
  assert.equal(parsed.ttl_seconds, defaultAdvisoryTtlSeconds);
  assert.equal(parsed.min_idle_hours, 24);
  assert.equal(parsed.count, 2);
  const expectedEligible = [advisoryPathKey(wtA), advisoryPathKey(wtB)].sort();
  assert.deepEqual(parsed.eligible, expectedEligible);

  const loaded = readAdvisoryCache({
    commonBytes,
    expectedMinIdleHours: 24,
    stateDir,
    nowEpochSec: 1_760_000_100,
  });
  assert.ok(loaded);
  assert.equal(loaded.schema, 1);
  assert.equal(loaded.count, 2);
  assert.deepEqual(loaded.eligible, expectedEligible);

  // Self-exclude caller cwd (exact match and descendant subdir), unrelated cwd keeps full count.
  assert.equal(effectiveAdvisoryCount(loaded, wtA), 1);
  assert.equal(
    effectiveAdvisoryCount(loaded, Buffer.from("/repos/worktrees/a/sub/dir", "utf8")),
    1,
  );
  assert.equal(effectiveAdvisoryCount(loaded, Buffer.from("/repos/worktrees/other", "utf8")), 2);

  // Filtered or incomplete runs never overwrite the existing cache.
  const skipped = publishAdvisoryCache({
    commonBytes,
    eligiblePaths: [],
    minIdleHours: 24,
    completeUnfilteredRun: false,
    stateDir,
    nowMs: nowMs + 10_000,
  });
  assert.deepEqual(skipped, { ok: true, skipped: true });
  const unchanged = readAdvisoryCache({
    commonBytes,
    expectedMinIdleHours: 24,
    stateDir,
    nowEpochSec: 1_760_000_100,
  });
  assert.equal(unchanged?.count, 2);
});

void test("WL-invalid-advisory-cache ignores unknown schema, expired/future TTL, wrong repo, min_idle_hours mismatch, count mismatch, and non-UTF-8", (t) => {
  const root = makeTempState(t);
  const stateDir = join(root, "swarmready");
  mkdirSync(stateDir, { mode: 0o700 });
  const commonBytes = Buffer.from("/repos/sample/.git", "utf8");
  const repoId = advisoryRepoId(commonBytes);
  const wtKey = advisoryPathKey(Buffer.from("/repos/wt/1", "utf8"));
  const filePath = advisoryCachePath(stateDir, commonBytes);
  const nowSec = 1_760_000_100;

  const basePayload = {
    schema: 1,
    repo: repoId,
    at: 1_760_000_000,
    observed_at: "2025-10-09T08:53:20.000Z",
    ttl_seconds: 900,
    min_idle_hours: 24,
    count: 1,
    eligible: [wtKey],
  };

  const writeCase = (content: string | Buffer) => {
    rmSync(filePath, { force: true });
    writeFileSync(filePath, content, { mode: 0o600 });
    chmodSync(filePath, 0o600);
  };

  // Positive control with unknown additive field (readers MUST ignore additive fields in schema 1).
  writeCase(JSON.stringify({ ...basePayload, extra_future_field: "ignored" }));
  assert.ok(
    readAdvisoryCache({ commonBytes, expectedMinIdleHours: 24, stateDir, nowEpochSec: nowSec }),
  );

  const invalidCases: [string, Record<string, unknown> | Buffer][] = [
    ["schema v2", { ...basePayload, schema: 2 }],
    ["missing schema", { ...basePayload, schema: undefined }],
    ["string schema", { ...basePayload, schema: "1" }],
    [
      "expired TTL exact boundary",
      {
        ...basePayload,
        at: nowSec - 900,
        observed_at: new Date((nowSec - 900) * 1000).toISOString(),
      },
    ],
    [
      "expired TTL past boundary",
      {
        ...basePayload,
        at: nowSec - 901,
        observed_at: new Date((nowSec - 901) * 1000).toISOString(),
      },
    ],
    ["non-positive ttl_seconds", { ...basePayload, ttl_seconds: 0 }],
    ["fractional ttl_seconds", { ...basePayload, ttl_seconds: 60.5 }],
    [
      "future timestamp",
      { ...basePayload, at: nowSec + 1, observed_at: new Date((nowSec + 1) * 1000).toISOString() },
    ],
    ["wrong repo", { ...basePayload, repo: "0".repeat(64) }],
    ["min_idle_hours mismatch", { ...basePayload, min_idle_hours: 12 }],
    ["negative min_idle_hours", { ...basePayload, min_idle_hours: -1 }],
    ["count mismatch", { ...basePayload, count: 2 }],
    ["bad eligible hash length", { ...basePayload, eligible: ["abcd"] }],
    [
      "unsorted eligible",
      { ...basePayload, count: 2, eligible: ["ffffffffffffffff", "0000000000000000"] },
    ],
    ["duplicate eligible hashes", { ...basePayload, count: 2, eligible: [wtKey, wtKey] }],
    ["observed_at mismatch with at", { ...basePayload, observed_at: "2025-10-09T09:53:20.000Z" }],
    ["invalid JSON", Buffer.from("{not-json", "utf8")],
    ["non-UTF-8 bytes", Buffer.from([0x7b, 0xff, 0xfe, 0x7d])],
  ];

  for (const [label, payload] of invalidCases) {
    writeCase(Buffer.isBuffer(payload) ? payload : JSON.stringify(payload));
    const res = readAdvisoryCache({
      commonBytes,
      expectedMinIdleHours: 24,
      stateDir,
      nowEpochSec: nowSec,
    });
    assert.equal(res, undefined, "expected undefined for " + label);
  }
});

void test("WL-invalid-advisory-cache rejects symlink, FIFO, hardlink, wrong owner, 0644 mode, and >65536 bytes without hanging", (t) => {
  const root = makeTempState(t);
  const stateDir = join(root, "swarmready");
  mkdirSync(stateDir, { mode: 0o700 });
  const commonBytes = Buffer.from("/repos/fs-checks/.git", "utf8");
  const filePath = advisoryCachePath(stateDir, commonBytes);
  const nowMs = 1_760_000_000_000;

  const pub = publishAdvisoryCache({
    commonBytes,
    eligiblePaths: [Buffer.from("/repos/wt/x", "utf8")],
    minIdleHours: 24,
    completeUnfilteredRun: true,
    stateDir,
    nowMs,
  });
  assert.equal(pub.ok, true);
  assert.equal(pub.skipped, false);
  const validBytes = readFileSync(filePath);

  // 1. Non-0600 modes (0644, 0700, 0400) and special bits (01600, 02600 #661 O-r2-2) rejected; exact 0600 accepted.
  for (const badMode of [0o644, 0o700, 0o400, 0o1600, 0o2600]) {
    chmodSync(filePath, badMode);
    assert.equal(
      readAdvisoryCache({
        commonBytes,
        expectedMinIdleHours: 24,
        stateDir,
        nowEpochSec: 1_760_000_010,
      }),
      undefined,
      "expected mode 0" + badMode.toString(8) + " to be rejected",
    );
  }
  chmodSync(filePath, 0o600);
  assert.ok(
    readAdvisoryCache({
      commonBytes,
      expectedMinIdleHours: 24,
      stateDir,
      nowEpochSec: 1_760_000_010,
    }),
  );

  // 1b. Parent directory mode 0777 and symlinked parent directory rejected when using stateDir.
  const worldDir = join(root, "world-dir");
  mkdirSync(worldDir, { mode: 0o777 });
  chmodSync(worldDir, 0o777);
  const worldFile = advisoryCachePath(worldDir, commonBytes);
  writeFileSync(worldFile, validBytes, { mode: 0o600 });
  chmodSync(worldFile, 0o600);
  assert.equal(
    readAdvisoryCache({
      commonBytes,
      expectedMinIdleHours: 24,
      stateDir: worldDir,
      nowEpochSec: 1_760_000_010,
    }),
    undefined,
    "expected parent dir 0777 to be rejected",
  );

  const symParent = join(root, "sym-parent");
  symlinkSync(stateDir, symParent);
  assert.equal(
    readAdvisoryCache({
      commonBytes,
      expectedMinIdleHours: 24,
      stateDir: symParent,
      nowEpochSec: 1_760_000_010,
    }),
    undefined,
    "expected symlinked parent dir to be rejected",
  );

  // 2. Wrong owner (simulated via injected euid) rejected.
  assert.equal(
    readAdvisoryCache({
      commonBytes,
      expectedMinIdleHours: 24,
      stateDir,
      nowEpochSec: 1_760_000_010,
      euid: () => (process.geteuid?.() ?? 1000) + 1,
    }),
    undefined,
  );

  // 3. Hardlink (nlink > 1) rejected.
  const hardlinkTarget = join(root, "hardlink-extra");
  linkSync(filePath, hardlinkTarget);
  assert.equal(
    readAdvisoryCache({
      commonBytes,
      expectedMinIdleHours: 24,
      stateDir,
      nowEpochSec: 1_760_000_010,
    }),
    undefined,
  );
  rmSync(hardlinkTarget, { force: true });

  // 4. Symlink rejected.
  const realCopy = join(root, "real-copy.json");
  writeFileSync(realCopy, validBytes, { mode: 0o600 });
  rmSync(filePath, { force: true });
  symlinkSync(realCopy, filePath);
  assert.equal(
    readAdvisoryCache({
      commonBytes,
      expectedMinIdleHours: 24,
      stateDir,
      nowEpochSec: 1_760_000_010,
    }),
    undefined,
  );

  // 5. Oversize (> 65536 bytes) rejected.
  rmSync(filePath, { force: true });
  const pad = " ".repeat(advisoryMaxBytes + 10);
  writeFileSync(filePath, validBytes.toString("utf8") + pad, { mode: 0o600 });
  chmodSync(filePath, 0o600);
  assert.equal(
    readAdvisoryCache({
      commonBytes,
      expectedMinIdleHours: 24,
      stateDir,
      nowEpochSec: 1_760_000_010,
    }),
    undefined,
  );

  // 6. FIFO rejected without hanging (O_NONBLOCK + lstat isFile check).
  rmSync(filePath, { force: true });
  execFileSync("mkfifo", ["-m", "0600", filePath]);
  assert.equal(
    readAdvisoryCache({
      commonBytes,
      expectedMinIdleHours: 24,
      stateDir,
      nowEpochSec: 1_760_000_010,
    }),
    undefined,
  );
});

void test("WL-invalid-advisory-cache write failure returns advisory-unavailable without throwing", (t) => {
  const root = makeTempState(t);
  const commonBytes = Buffer.from("/repos/unwritable/.git", "utf8");

  // 1. State dir is a symlink -> advisory-unavailable.
  const realDir = join(root, "real-dir");
  mkdirSync(realDir, { mode: 0o700 });
  const symDir = join(root, "sym-dir");
  symlinkSync(realDir, symDir);
  const symRes = publishAdvisoryCache({
    commonBytes,
    eligiblePaths: [],
    minIdleHours: 24,
    completeUnfilteredRun: true,
    stateDir: symDir,
    nowMs: 1_760_000_000_000,
  });
  assert.equal(symRes.ok, false);
  assert.equal(symRes.reason, "advisory-unavailable");
  assert.equal(symRes.next, advisoryUnavailableNext);

  // 2. State dir has mode 0755 -> advisory-unavailable (never chmods existing dir).
  const badModeDir = join(root, "bad-mode");
  mkdirSync(badModeDir, { mode: 0o755 });
  chmodSync(badModeDir, 0o755);
  const modeRes = publishAdvisoryCache({
    commonBytes,
    eligiblePaths: [],
    minIdleHours: 24,
    completeUnfilteredRun: true,
    stateDir: badModeDir,
    nowMs: 1_760_000_000_000,
  });
  assert.equal(modeRes.ok, false);
  assert.equal(modeRes.reason, "advisory-unavailable");
  assert.equal(modeRes.next, advisoryUnavailableNext);
  assert.equal(lstatSync(badModeDir).mode & 0o777, 0o755);

  // 3. Read-only directory -> advisory-unavailable.
  const roDir = join(root, "ro-dir");
  mkdirSync(roDir, { mode: 0o700 });
  chmodSync(roDir, 0o500);
  t.after(() => {
    try {
      chmodSync(roDir, 0o700);
    } catch {
      // Ignore cleanup errors.
    }
  });
  const roRes = publishAdvisoryCache({
    commonBytes,
    eligiblePaths: [],
    minIdleHours: 24,
    completeUnfilteredRun: true,
    stateDir: roDir,
    nowMs: 1_760_000_000_000,
  });
  assert.equal(roRes.ok, false);
  assert.equal(roRes.reason, "advisory-unavailable");
  assert.equal(roRes.next, advisoryUnavailableNext);

  // 4. Oversize payload (> 65536 bytes) -> advisory-unavailable without writing file.
  const okDir = join(root, "ok-dir");
  mkdirSync(okDir, { mode: 0o700 });
  const manyPaths = Array.from({ length: 4000 }, (_, i) => Buffer.from(`/repos/wt/p-${i}`, "utf8"));
  const overRes = publishAdvisoryCache({
    commonBytes,
    eligiblePaths: manyPaths,
    minIdleHours: 24,
    completeUnfilteredRun: true,
    stateDir: okDir,
    nowMs: 1_760_000_000_000,
  });
  assert.equal(overRes.ok, false);
  assert.equal(overRes.reason, "advisory-unavailable");
  assert.equal(overRes.next, advisoryUnavailableNext);
});
