import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
function fixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "inventory-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const topic = join(root, "harness", "child");
  mkdirSync(repo);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, env, stdio: ["ignore", "pipe", "pipe"] })
      .toString()
      .trim();
  git("init", "-b", "main");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=fixture@localhost",
    "commit",
    "--allow-empty",
    "-m",
    "Initial",
  );
  git("worktree", "add", "-b", "topic", topic);
  const cli = (cwd: string, ...args: string[]) =>
    execFileSync(process.execPath, [join(import.meta.dirname, "../cli.ts"), "worktree", ...args], {
      cwd,
      env,
      encoding: "utf8",
    });
  const list = (cwd = repo, ...args: string[]) => {
    const output = cli(cwd, "inventory", "--repo-dir", repo, "--json", ...args);
    const { data, ok, command } = JSON.parse(output) as {
      ok: boolean;
      command: string;
      data: {
        id: string;
        path: string;
        branch: string | null;
        head: string;
        verdict: string;
        reason: string;
        next: string;
      }[];
    };
    assert.equal(ok, true);
    assert.equal(command, "swarmready worktree inventory");
    for (const row of data) {
      assert.equal(row.verdict, "keep");
      assert.ok(row.next);
    }
    return data;
  };
  const rows = (cwd = repo, ...args: string[]) => list(cwd, "--default-branch", "main", ...args);
  const reason = (cwd = repo, ...args: string[]) =>
    rows(cwd, ...args).find((row) => row.path === topic)?.reason;
  return { repo, root, topic, git, cli, list, rows, reason };
}

void test("WL-unregistered-directory", (t) => {
  const { root, repo, topic, rows } = fixture(t);
  const orphan = join(root, "harness", "orphan");
  mkdirSync(orphan);
  assert.deepEqual(
    rows().map((r) => r.path),
    [repo, topic],
  );
  assert.ok(existsSync(orphan));
});

void test("WL-protected-checkout", (t) => {
  const { repo, topic, git, list, rows, reason } = fixture(t);
  assert.equal(rows()[0]?.reason, "primary-checkout");
  assert.equal(list()[1]?.reason, "unverified-policy");
  assert.equal(reason(), "inspection-incomplete");
  assert.equal(reason(repo, "--protected-ref", "refs/heads/bad..ref"), "unverified-policy");
  assert.equal(list(repo, "--default-branch", "bad name")[1]?.reason, "unverified-policy");
  assert.equal(reason(topic), "invoking-checkout");
  mkdirSync(join(topic, "sub"));
  assert.equal(reason(join(topic, "sub")), "invoking-checkout");
  assert.equal(reason(repo, "--protected-ref", "refs/heads/topic"), "protected-branch");
  assert.equal(reason(repo, "--protected-pattern", "refs/heads/top*"), "protected-branch");
  git("switch", "--detach");
  git("-C", topic, "switch", "main");
  assert.equal(reason(), "default-branch");
});

void test("WL-worktree-lock", (t) => {
  const { repo, topic, git, rows } = fixture(t);

  const snapshot = () =>
    [repo, topic].flatMap((dir) =>
      [dir, ...readdirSync(dir, { recursive: true, encoding: "utf8" }).map((p) => join(dir, p))]
        .sort()
        .map((path) => {
          const { mtimeNs, ctimeNs, ino } = lstatSync(path, { bigint: true });
          return [path, mtimeNs, ctimeNs, ino];
        }),
    );
  const unlocked = snapshot();
  assert.equal(rows()[1]?.reason, "inspection-incomplete");
  assert.deepEqual(snapshot(), unlocked);
  git("worktree", "lock", "--reason", "still busy", topic);
  const before = snapshot();
  const locked = rows()[1];
  assert.equal(locked?.reason, "worktree-lock");
  assert.match(locked.next, /worktree list --porcelain/u);
  assert.deepEqual(snapshot(), before);
  assert.match(git("worktree", "list", "--porcelain"), /locked still busy/u);
});

void test("WL-prunable-registration", (t) => {
  const { root, topic, git, reason } = fixture(t);
  const moved = join(root, "moved");
  renameSync(topic, moved);
  assert.equal(reason(), "prunable-registration");
  assert.ok(existsSync(moved));
  rmSync(moved, { recursive: true });
  assert.equal(reason(), "prunable-registration");
  assert.ok(git("worktree", "list", "--porcelain").includes(topic));
});

void test("WL-registered-path-symlink", async (t) => {
  const { repo, root, topic, reason } = fixture(t);
  const target = join(root, "target");
  renameSync(topic, target);
  symlinkSync(target, topic);
  mkdirSync(join(target, "sub"));
  assert.equal(reason(join(target, "sub")), "invoking-checkout");
  assert.equal(reason(repo), "inspection-incomplete");
  const { canonicalCheckout } = await import("./identity.ts");
  assert.equal(canonicalCheckout(topic), canonicalCheckout(target));
  rmSync(topic);
  symlinkSync(repo, topic);
  assert.equal(reason(root), "unreadable-git-identity");
  assert.ok(existsSync(target));
});

void test("WL-unreadable-git-identity", async (t) => {
  const { repo, topic, root, git, reason } = fixture(t);
  const pointer = join(topic, ".git");
  const saved = join(root, "saved");
  chmodSync(pointer, 0);
  assert.equal(reason(), "unreadable-git-identity");
  chmodSync(pointer, 0o644);
  renameSync(pointer, saved);
  symlinkSync(saved, pointer);
  assert.equal(reason(), "unreadable-git-identity");
  rmSync(pointer);
  mkdirSync(pointer);
  assert.equal(reason(), "unreadable-git-identity");
  rmSync(pointer, { recursive: true });
  const other = join(root, "other");
  git("worktree", "add", "--detach", other);
  writeFileSync(pointer, readFileSync(join(other, ".git")));
  assert.equal(reason(), "unreadable-git-identity");
  renameSync(saved, pointer);
  const { inventory } = await import("./inventory.ts");
  const { inspectGit } = await import("../shared/git.ts");
  for (const fault of ["timeout", "head"]) {
    const results = inventory(
      { repo, cwd: repo, defaultBranch: "main", refs: [], patterns: [] },
      (cwd, args) => {
        if (cwd === topic && fault === "timeout") throw new Error("ETIMEDOUT");
        const bytes = inspectGit(cwd, args);
        return cwd === topic
          ? Buffer.from(bytes.toString().replace(git("rev-parse", "HEAD"), "0".repeat(40)))
          : bytes;
      },
    );
    assert.equal(results.find((row) => row.path === topic)?.reason, "unreadable-git-identity");
    assert.equal(results.find((row) => row.path === other)?.reason, "inspection-incomplete");
  }
  assert.ok(existsSync(pointer) && existsSync(other));
  assert.equal(git("worktree", "list").split("\n").length, 3);
});

void test("WL-non-utf8-registration", (t) => {
  const { repo, root, git, rows } = fixture(t);
  const before = rows();
  const bad = join(root, "zbad");
  git("worktree", "add", "-b", "bad", bad);
  const admin = git("-C", bad, "rev-parse", "--absolute-git-dir");
  const binary = Buffer.from([255]);
  const badPath = Buffer.concat([Buffer.from(bad), binary]);
  // Some filesystems reject invalid UTF-8 filenames. Git still lists the raw registration.
  if (process.platform === "linux") renameSync(bad, badPath);
  writeFileSync(join(admin, "gitdir"), Buffer.concat([badPath, Buffer.from("/.git\n")]));
  const paths = rows(repo);
  assert.deepEqual(paths.slice(0, 2), before);
  assert.equal(paths[2]?.reason, "non-utf8-registration");
  if (process.platform === "linux") {
    assert.ok(existsSync(badPath));
    renameSync(badPath, bad);
  }
  writeFileSync(join(admin, "gitdir"), bad + "/.git\n");
  writeFileSync(
    join(admin, "HEAD"),
    Buffer.concat([Buffer.from("ref: refs/heads/bad"), binary, Buffer.from("\n")]),
  );
  const branches = rows();
  assert.deepEqual(branches.slice(0, 2), before);
  assert.equal(branches[2]?.reason, "non-utf8-registration");
  assert.ok(!JSON.stringify([paths, branches]).includes("\uFFFD"));
});

void test("inventory text, duplicate IDs and contract", (t) => {
  const { repo, root, git, cli, rows } = fixture(t);
  git("worktree", "add", "--detach", join(root, "else\nwhere", "child"));
  const entries = rows(repo, "--mode", "auto", "--min-idle-hours", "0.5");
  assert.equal(entries.length, 3);
  assert.equal(new Set(entries.map((row) => row.id)).size, 3);
  for (const entry of entries.slice(1)) assert.match(entry.id, /^child~[0-9a-f]{12}$/u);
  assert.equal(entries[1]?.branch, null);
  assert.equal(entries[1].head, git("rev-parse", "HEAD"));
  const lines = cli(repo, "inventory", "--mode", "advise").trimEnd().split("\n");
  assert.equal(lines.length, 3);
  for (const line of lines) assert.match(line, /^keep /u);
  assert.deepEqual((JSON.parse(cli(root, "contract", "--json")) as { data: unknown }).data, {
    version: 1,
    capabilities: ["inventory"],
  });
});
