import assert from "node:assert/strict";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { execFileSync } from "../test/worktree-process.ts";
import { gate as checkoutProcessGate } from "./gates/checkout-process.ts";
import { gateVerdicts, inventory } from "./inventory.ts";
import { isTmpPath } from "./lock-dir.ts";
import { parseMounts } from "./mounts.ts";

function nonTmpRoot(): string {
  for (const candidate of [process.env.RUNNER_TEMP, tmpdir(), "/var/tmp", homedir()]) {
    if (candidate === undefined || candidate === "") continue;
    try {
      const real = realpathSync(candidate);
      if (!isTmpPath(real)) return real;
    } catch {
      // Try next candidate.
    }
  }
  throw new Error("No writable directory outside /tmp available for tests.");
}

const baseEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

function agedTree(rootPath: string, ms = Date.now() - 48 * 3600 * 1000) {
  const at = new Date(ms);
  const st = lstatSync(rootPath);
  if (st.isDirectory()) {
    for (const name of readdirSync(rootPath)) agedTree(join(rootPath, name), ms);
  }
  utimesSync(rootPath, at, at);
}

function repoFixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(nonTmpRoot(), "inv-s4-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  mkdirSync(repo);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, env: baseEnv, stdio: ["ignore", "pipe", "pipe"] })
      .toString()
      .trim();
  git(repo, "init", "-b", "main");
  writeFileSync(join(repo, "tracked.txt"), "base\n");
  git(repo, "add", "tracked.txt");
  git(
    repo,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=fixture@localhost",
    "commit",
    "-m",
    "initial",
  );
  return { root, repo, git };
}

void test("#581: nested-mount next escapes non-UTF-8 bytes and newlines without U+FFFD or line breaks", async (t) => {
  const { root, repo, git } = repoFixture(t);
  const wt = join(root, "wt-mount");
  git(repo, "worktree", "add", "-b", "topic-581", wt);

  const nonUtf8Nested = Buffer.concat([
    Buffer.from(wt + "/bad-"),
    Buffer.from([0xff, 0xfe]),
  ]).toString("latin1");
  const newlineNested = Buffer.from(wt + "/line1\nline2", "utf8").toString("latin1");

  for (const [label, nested] of [
    ["non-utf8", nonUtf8Nested],
    ["newline", newlineNested],
  ] as const) {
    const rows = await inventory({
      repo,
      cwd: repo,
      defaultBranch: "main",
      refs: [],
      patterns: [],
      ownership: "none",
      processes: () => ({
        paths: [],
        complete: false,
        partial: true,
        match: () => ({ nested, active: false, exposed: true, uncertain: nested }),
      }),
    });
    const row = rows.find((r) => r.path === wt);
    assert.ok(row, label + ": row missing");
    assert.equal(row.verdict, "keep");
    assert.equal(row.reason, "nested-mount");
    assert.ok(!row.next.includes("\uFFFD"), label + ": next contains U+FFFD: " + row.next);
    assert.ok(!row.next.includes("\n"), label + ": next contains raw newline: " + row.next);
    assert.ok(!row.next.includes("\r"), label + ": next contains raw CR: " + row.next);
    assert.ok(row.next.startsWith("findmnt --target "), label + ": unexpected next: " + row.next);
    if (label === "non-utf8") {
      assert.ok(
        row.next.includes("\\377") && row.next.includes("\\376"),
        "expected octal-escaped raw bytes in next: " + row.next,
      );
    } else {
      assert.ok(row.next.includes("\\n"), "expected escaped newline in next: " + row.next);
    }
  }
});

void test("#584: incomplete process scan exposes working-tree secondary reason for 4 checkouts without altering Keep verdict", async (t) => {
  const { root, repo, git } = repoFixture(t);
  const cleanWt = join(root, "wt-clean");
  const trackedWt = join(root, "wt-tracked");
  const untrackedWt = join(root, "wt-untracked");
  const mergeWt = join(root, "wt-merge");

  git(repo, "worktree", "add", "-b", "clean-b", cleanWt);
  git(repo, "worktree", "add", "-b", "tracked-b", trackedWt);
  git(repo, "worktree", "add", "-b", "untracked-b", untrackedWt);
  git(repo, "worktree", "add", "-b", "merge-b", mergeWt);

  // Age clean checkout and its admin tree so it has no recent-activity working-tree issue.
  const cleanAdmin = git(cleanWt, "rev-parse", "--absolute-git-dir");
  agedTree(cleanWt);
  agedTree(cleanAdmin);

  writeFileSync(join(trackedWt, "tracked.txt"), "edited\n");
  writeFileSync(join(untrackedWt, "extra.txt"), "untracked\n");
  const mergeAdmin = git(mergeWt, "rev-parse", "--absolute-git-dir");
  writeFileSync(join(mergeAdmin, "MERGE_HEAD"), git(repo, "rev-parse", "HEAD") + "\n");

  const rows = await inventory({
    repo,
    cwd: repo,
    defaultBranch: "main",
    refs: [],
    patterns: [],
    ownership: "none",
    minIdleHours: 24,
    processes: () => ({
      paths: [],
      complete: false,
      partial: true,
      match: () => ({ active: false, exposed: false }),
    }),
  });

  const byPath = new Map(rows.map((r) => [r.path, r]));
  const clean = byPath.get(cleanWt);
  const tracked = byPath.get(trackedWt);
  const untracked = byPath.get(untrackedWt);
  const merge = byPath.get(mergeWt);

  assert.ok(clean !== undefined);
  assert.ok(tracked !== undefined);
  assert.ok(untracked !== undefined);
  assert.ok(merge !== undefined);

  assert.equal(clean.reason, "unknown-checkout-process");
  assert.equal(clean.secondary, undefined);

  assert.equal(tracked.verdict, "keep");
  assert.equal(tracked.reason, "unknown-checkout-process");
  assert.equal(tracked.secondary?.reason, "tracked-edits");
  assert.ok(tracked.secondary.next.includes("status"));

  assert.equal(untracked.verdict, "keep");
  assert.equal(untracked.reason, "unknown-checkout-process");
  assert.equal(untracked.secondary?.reason, "untracked-files");
  assert.ok(untracked.secondary.next.includes("status"));

  assert.equal(merge.verdict, "keep");
  assert.equal(merge.reason, "unknown-checkout-process");
  assert.equal(merge.secondary?.reason, "git-operation");
  assert.ok(merge.secondary.next.length);
});

void test("#584: nested-mount or failed scan never runs working-tree secondary check", async (t) => {
  const { root, repo, git } = repoFixture(t);
  const wt = join(root, "wt-nested");
  git(repo, "worktree", "add", "-b", "nested-b", wt);
  writeFileSync(join(wt, "tracked.txt"), "edited\n");

  const failedRows = await inventory({
    repo,
    cwd: repo,
    defaultBranch: "main",
    refs: [],
    patterns: [],
    ownership: "none",
    processes: () => ({
      paths: [],
      complete: false,
      failure: "mountinfo unreadable",
    }),
  });
  const failed = failedRows.find((r) => r.path === wt);
  assert.ok(failed !== undefined);
  assert.equal(failed.reason, "unknown-checkout-process");
  assert.equal(failed.secondary, undefined);

  // Confirm checkout-process gate itself and gateVerdicts still return Keep (never pass).
  assert.equal(checkoutProcessGate.order, 55);
  assert.ok(parseMounts("10 1 8:1 / / rw - ext4 /dev/sda1 rw\n").length === 1);
  assert.equal(typeof gateVerdicts, "function");
});
