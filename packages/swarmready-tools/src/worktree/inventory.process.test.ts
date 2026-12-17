import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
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
import { isAbsolute, join } from "node:path";
import { test, type TestContext } from "node:test";

const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
function fixture(t: TestContext, gitConfig: string[] = []) {
  const cliEnv: NodeJS.ProcessEnv = { ...env };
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
  git(...gitConfig, "worktree", "add", "-b", "topic", topic);
  const cli = (cwd: string, ...args: string[]) =>
    execFileSync(process.execPath, [join(import.meta.dirname, "../cli.ts"), "worktree", ...args], {
      cwd,
      env: cliEnv,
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
  return { repo, root, topic, git, cli, cliEnv, list, rows, reason };
}

function metadataSnapshot(...dirs: string[]) {
  return dirs.flatMap((dir) =>
    [dir, ...readdirSync(dir, { recursive: true, encoding: "utf8" }).map((p) => join(dir, p))]
      .sort()
      .map((path) => {
        const { mtimeNs, ctimeNs, ino } = lstatSync(path, { bigint: true });
        return [path, mtimeNs, ctimeNs, ino];
      }),
  );
}

void test("WL-unregistered-directory", (t) => {
  const { root, repo, topic, rows } = fixture(t);
  const orphan = join(root, "harness", "orphan");
  mkdirSync(orphan);
  const entries = rows();
  assert.deepEqual(
    entries.map((r) => r.path),
    [repo, topic],
  );
  // A basename that is unique in the listing is its own ID.
  assert.deepEqual(
    entries.map((r) => r.id),
    ["repo", "child"],
  );
  assert.ok(existsSync(orphan));
});

void test("WL-protected-checkout", (t) => {
  const { repo, topic, git, list, rows, reason } = fixture(t);
  assert.equal(rows()[0]?.reason, "primary-checkout");
  assert.equal(list()[1]?.reason, "unverified-policy");
  assert.equal(reason(), "recent-activity");
  assert.equal(reason(repo, "--protected-ref", "refs/heads/bad..ref"), "unverified-policy");
  assert.equal(list(repo, "--default-branch", "bad name")[1]?.reason, "unverified-policy");
  assert.equal(reason(topic), "invoking-checkout");
  mkdirSync(join(topic, "sub"));
  assert.equal(reason(join(topic, "sub")), "invoking-checkout");
  assert.equal(reason(repo, "--protected-ref", "refs/heads/topic"), "protected-branch");
  assert.equal(reason(repo, "--protected-pattern", "refs/heads/top*"), "protected-branch");
  assert.equal(reason(repo, "--protected-pattern", "release/*"), "unverified-policy");
  assert.equal(reason(repo, "--protected-ref", "release/next"), "unverified-policy");
  assert.equal(reason(repo, "--protected-pattern", "refs/heads/bad..*"), "unverified-policy");
  git("-C", topic, "switch", "-c", "release/1/2");
  assert.equal(reason(repo, "--protected-pattern", "refs/heads/release/*"), "protected-branch");
  git("switch", "--detach");
  git("-C", topic, "switch", "main");
  assert.equal(reason(), "default-branch");
  assert.equal(list(repo, "--default-branch", "mian")[1]?.reason, "unverified-policy");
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
  assert.equal(rows()[1]?.reason, "recent-activity");
  assert.deepEqual(snapshot(), unlocked);
  git("worktree", "lock", topic);
  const plain = snapshot();
  assert.equal(rows()[1]?.reason, "worktree-lock");
  assert.deepEqual(snapshot(), plain);
  git("worktree", "unlock", topic);
  git("worktree", "lock", "--reason", "still busy", topic);
  const before = snapshot();
  const locked = rows()[1];
  assert.equal(locked?.reason, "worktree-lock");
  assert.match(locked.next, /worktree list --porcelain/u);
  assert.deepEqual(snapshot(), before);
  assert.match(git("worktree", "list", "--porcelain"), /locked still busy/u);
});

void test("WL-prunable-registration", (t) => {
  const { root, topic, git, reason, rows } = fixture(t);
  const healthy = join(root, "healthy");
  git("worktree", "add", "--detach", healthy);
  const moved = join(root, "moved");
  renameSync(topic, moved);
  assert.equal(reason(), "prunable-registration");
  assert.ok(existsSync(moved));
  rmSync(moved, { recursive: true });
  const inspected = rows();
  assert.equal(inspected.find((row) => row.path === topic)?.reason, "prunable-registration");
  // A missing checkout cannot share an admin directory, so it does not make others uncertain.
  const unaffected = inspected.find((row) => row.path === healthy);
  assert.ok(unaffected);
  assert.notEqual(unaffected.reason, "unreadable-git-identity");
  assert.ok(git("worktree", "list", "--porcelain").includes(topic));
});

void test("WL-registered-path-symlink", async (t) => {
  const { repo, root, topic, reason } = fixture(t);
  const target = join(root, "target");
  renameSync(topic, target);
  symlinkSync(target, topic);
  mkdirSync(join(target, "sub"));
  assert.equal(reason(join(target, "sub")), "invoking-checkout");
  assert.equal(reason(repo), "recent-activity");
  const { canonicalCheckout } = await import("./identity.ts");
  assert.equal(canonicalCheckout(topic), canonicalCheckout(target));
  rmSync(topic);
  symlinkSync(repo, topic);
  assert.equal(reason(root), "unreadable-git-identity");
  assert.ok(existsSync(target));
});

void test("WL-unreadable-git-identity", async (t) => {
  const { repo, topic, root, git, reason, rows } = fixture(t);
  git("-C", topic, "switch", "--detach");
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
  const before = metadataSnapshot(repo, topic, other);
  const swapped = rows();
  assert.equal(swapped.find((row) => row.path === topic)?.reason, "unreadable-git-identity");
  assert.equal(swapped.find((row) => row.path === other)?.reason, "unreadable-git-identity");
  assert.deepEqual(metadataSnapshot(repo, topic, other), before);
  git("worktree", "lock", topic);
  const beforeLocked = metadataSnapshot(repo, topic, other);
  const locked = rows();
  assert.equal(locked.find((row) => row.path === topic)?.reason, "worktree-lock");
  assert.equal(locked.find((row) => row.path === other)?.reason, "unreadable-git-identity");
  assert.deepEqual(metadataSnapshot(repo, topic, other), beforeLocked);
  git("worktree", "unlock", topic);
  renameSync(saved, pointer);

  const otherPointer = join(other, ".git");
  const originalOther = readFileSync(otherPointer);
  writeFileSync(otherPointer, readFileSync(pointer));
  const reverseSwap = rows().filter((row) => row.path !== repo);
  assert.deepEqual(
    reverseSwap.map((row) => row.path),
    [topic, other],
  );
  for (const row of reverseSwap) assert.equal(row.reason, "unreadable-git-identity");
  writeFileSync(otherPointer, originalOther);

  const { inventory } = await import("./inventory.ts");
  const { inspectGit } = await import("./git.ts");
  for (const fault of ["timeout", "head"]) {
    const results = await Promise.resolve(
      inventory({ repo, cwd: repo, defaultBranch: "main", refs: [], patterns: [] }, (cwd, args) => {
        if (cwd === topic && fault === "timeout") throw new Error("ETIMEDOUT");
        const bytes = inspectGit(cwd, args);
        return cwd === topic
          ? Buffer.from(bytes.toString().replace(git("rev-parse", "HEAD"), "0".repeat(40)))
          : bytes;
      }),
    );
    assert.equal(results.find((row) => row.path === topic)?.reason, "unreadable-git-identity");
    assert.equal(results.find((row) => row.path === other)?.reason, "recent-activity");
  }
  assert.ok(existsSync(pointer) && existsSync(other));
  assert.equal(git("worktree", "list").split("\n").length, 3);
});

for (const form of [
  "symlink to gitfile",
  "symlink to admin",
  "CRLF",
  "multiple newlines",
  "NUL",
  "relative gitdir through a symlink and parent segment",
] as const) {
  void test("WL-unreadable-git-identity detects a shared admin through " + form, (t) => {
    const { root, topic, git, rows } = fixture(t);
    const other = join(root, "other");
    git("worktree", "add", "--detach", other);
    const unrelated = join(root, "unrelated");
    git("worktree", "add", "--detach", unrelated);
    const admin = git("-C", other, "rev-parse", "--absolute-git-dir");
    const pointer = join(topic, ".git");
    rmSync(pointer);
    if (form === "symlink to gitfile") symlinkSync(join(other, ".git"), pointer);
    else if (form === "symlink to admin") symlinkSync(admin, pointer);
    else if (form === "relative gitdir through a symlink and parent segment") {
      const bridge = join(root, "bridge");
      mkdirSync(bridge);
      symlinkSync(bridge, join(topic, "link"));
      writeFileSync(pointer, "gitdir: link/../repo/.git/worktrees/other\n");
    } else {
      const endings = { CRLF: "\r\n", "multiple newlines": "\n\n", NUL: "\0ignored\n" };
      writeFileSync(pointer, "gitdir: " + admin + endings[form]);
    }

    assert.equal(git("-C", topic, "rev-parse", "--absolute-git-dir"), admin);
    const inventory = rows();
    const linked = inventory.filter((row) => row.path === topic || row.path === other);
    assert.equal(linked.length, 2);
    for (const row of linked) assert.equal(row.reason, "unreadable-git-identity");
    const untouched = inventory.find((row) => row.path === unrelated);
    assert.ok(untouched);
    assert.notEqual(untouched.reason, "unreadable-git-identity");
  });
}

void test("WL-unreadable-git-identity detects a shared admin through a 1 MiB pointer", (t) => {
  const { root, topic, git, rows } = fixture(t);
  const other = join(root, "other");
  git("worktree", "add", "--detach", other);
  const head = Buffer.from("gitdir: " + git("-C", other, "rev-parse", "--absolute-git-dir"));
  // Git trims trailing newlines and accepts a pointer up to exactly 1 MiB.
  writeFileSync(
    join(topic, ".git"),
    Buffer.concat([head, Buffer.alloc((1 << 20) - head.length, 10)]),
  );
  const entries = rows();
  assert.equal(entries.find((row) => row.path === topic)?.reason, "unreadable-git-identity");
  assert.equal(entries.find((row) => row.path === other)?.reason, "unreadable-git-identity");
});

void test("WL-worktree-lock preserves the canonical path of a locked checkout", async (t) => {
  const { root, topic, git } = fixture(t);
  git("worktree", "lock", topic);
  const physical = join(root, "physical");
  renameSync(join(root, "harness"), physical);
  symlinkSync(physical, join(root, "harness"));
  const { registrations } = await import("./registrations.ts");
  const list = Buffer.from(git("worktree", "list", "--porcelain", "-z"));
  const lockedTarget = () =>
    registrations(list).find((entry) => entry.path === topic)?.lockedTarget;
  assert.equal(lockedTarget(), join(physical, "child"));
  writeFileSync(join(topic, ".git"), "malformed gitfile\n");
  assert.equal(lockedTarget(), join(physical, "child"));
});

void test("WL-worktree-lock keeps registrations shared by a checkout owned by another user", (t) => {
  const { root, topic, git, rows, cliEnv } = fixture(t);
  const other = join(root, "other");
  git("worktree", "add", "--detach", other);
  writeFileSync(join(topic, ".git"), readFileSync(join(other, ".git")));
  git("worktree", "lock", topic);
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "git"),
    '#!/bin/sh\nfor arg do\n  [ "$arg" != swarmready-admin ] || export GIT_TEST_ASSUME_DIFFERENT_OWNER=1\ndone\nexec "$WORKTREE_REAL_GIT" "$@"\n',
    { mode: 0o755 },
  );
  cliEnv.PATH = bin + ":" + (process.env.PATH ?? "");
  cliEnv.WORKTREE_REAL_GIT = execFileSync("sh", ["-c", "command -v git"], {
    encoding: "utf8",
  }).trim();
  const locked = rows();
  assert.equal(locked.find((row) => row.path === topic)?.reason, "worktree-lock");
  const peer = locked.find((row) => row.path === other);
  assert.equal(peer?.reason, "unreadable-git-identity");
  // The lookup resolved the shared admin, so the next command names the peer, not the lookup.
  assert.ok(peer.next.includes(other) && !peer.next.includes(topic));
});

for (const unreadable of ["pointer", "checkout"] as const) {
  void test(
    "WL-unreadable-git-identity keeps registrations shared by an unlocked checkout with an unreadable " +
      unreadable,
    (t) => {
      // capability: root bypasses the permission bits this fixture relies on.
      if (process.getuid?.() === 0) {
        t.skip("This fixture requires a non-root user");
        return;
      }
      const { root, topic, git, rows } = fixture(t);
      const other = join(root, "other");
      git("worktree", "add", "--detach", other);
      writeFileSync(join(topic, ".git"), readFileSync(join(other, ".git")));
      const path = unreadable === "pointer" ? join(topic, ".git") : topic;
      chmodSync(path, 0);
      let unlocked;
      try {
        unlocked = rows();
      } finally {
        chmodSync(path, unreadable === "pointer" ? 0o644 : 0o755);
      }
      assert.equal(unlocked.find((row) => row.path === other)?.reason, "unreadable-git-identity");
      assert.ok(unlocked.every((row) => row.verdict === "keep"));
    },
  );

  void test(
    "WL-worktree-lock keeps registrations shared by a locked checkout with an unreadable " +
      unreadable,
    (t) => {
      // capability: root bypasses the permission bits this fixture relies on.
      if (process.getuid?.() === 0) {
        t.skip("This fixture requires a non-root user");
        return;
      }
      const { root, topic, git, rows } = fixture(t);
      const other = join(root, "other");
      git("worktree", "add", "--detach", other);
      writeFileSync(join(topic, ".git"), readFileSync(join(other, ".git")));
      git("worktree", "lock", topic);
      const path = unreadable === "pointer" ? join(topic, ".git") : topic;
      chmodSync(path, 0);
      let locked;
      try {
        locked = rows();
      } finally {
        chmodSync(path, unreadable === "pointer" ? 0o644 : 0o755);
      }
      assert.equal(locked.find((row) => row.path === topic)?.reason, "worktree-lock");
      assert.equal(locked.find((row) => row.path === other)?.reason, "unreadable-git-identity");
    },
  );
}

for (const shape of ["an inaccessible parent", "a pointer link", "a gitdir link"] as const) {
  void test("WL-worktree-lock keeps peers when a locked checkout has " + shape, (t) => {
    // capability: root bypasses the permission bits this fixture relies on.
    if (process.getuid?.() === 0) {
      t.skip("This fixture requires a non-root user");
      return;
    }
    const { root, topic, git, rows } = fixture(t);
    const other = join(root, "other");
    git("worktree", "add", "--detach", other);
    git("worktree", "lock", topic);
    const admin = git("-C", other, "rev-parse", "--absolute-git-dir");
    const privateDir = join(root, "private");
    mkdirSync(privateDir);
    let denied = privateDir;
    if (shape === "an inaccessible parent") {
      writeFileSync(join(topic, ".git"), readFileSync(join(other, ".git")));
      denied = join(root, "harness");
    } else if (shape === "a pointer link") {
      writeFileSync(join(privateDir, "pointer"), readFileSync(join(other, ".git")));
      rmSync(join(topic, ".git"));
      symlinkSync(join(privateDir, "pointer"), join(topic, ".git"));
    } else {
      symlinkSync(admin, join(privateDir, "alias"));
      writeFileSync(join(topic, ".git"), "gitdir: " + join(privateDir, "alias") + "\n");
    }
    // The checkout's owner, who can traverse every directory, uses the other checkout's admin.
    assert.equal(git("-C", topic, "rev-parse", "--absolute-git-dir"), admin);
    chmodSync(denied, 0);
    let inspected;
    try {
      inspected = rows();
    } finally {
      chmodSync(denied, 0o755);
    }
    assert.equal(inspected.find((row) => row.path === topic)?.reason, "worktree-lock");
    const peer = inspected.find((row) => row.path === other);
    assert.equal(peer?.reason, "unreadable-git-identity");
    // The next command names the checkout whose admin could not be resolved.
    assert.ok(peer.next.includes(topic));
  });
}

void test("WL-worktree-lock ignores a locked checkout that is absent or has no pointer", (t) => {
  const { root, topic, git, rows } = fixture(t);
  const other = join(root, "other");
  git("worktree", "add", "--detach", other);
  git("worktree", "lock", topic);
  const saved = join(root, "saved");
  renameSync(topic, saved);
  const absent = rows();
  assert.equal(absent.find((row) => row.path === topic)?.reason, "worktree-lock");
  assert.notEqual(absent.find((row) => row.path === other)?.reason, "unreadable-git-identity");
  // An empty mount point: the directory exists without a pointer.
  mkdirSync(topic);
  const empty = rows();
  assert.equal(empty.find((row) => row.path === topic)?.reason, "worktree-lock");
  assert.notEqual(empty.find((row) => row.path === other)?.reason, "unreadable-git-identity");
});

void test("WL-worktree-lock bounds a lookup whose child ignores SIGTERM", (t) => {
  let childPidFile = "";
  t.after(() => {
    if (!existsSync(childPidFile)) return;
    try {
      process.kill(Number(readFileSync(childPidFile, "utf8")), "SIGKILL");
    } catch {
      // The lookup already killed the child.
    }
  });
  const { repo, root, topic, git } = fixture(t);
  git("worktree", "lock", topic);
  const other = join(root, "other");
  git("worktree", "add", "--detach", other);
  const bin = join(root, "bin");
  mkdirSync(bin);
  const fifo = join(root, "stall");
  childPidFile = join(root, "child-pid");
  const blocker = join(bin, "block-git");
  execFileSync("mkfifo", [fifo]);
  writeFileSync(
    blocker,
    '#!/bin/sh\ntrap "" TERM\nprintf "%s\\n" "$$" > "$WORKTREE_CHILD_PID_FILE"\nexec cat "$WORKTREE_STALL_FIFO"\n',
    { mode: 0o755 },
  );
  writeFileSync(
    join(bin, "git"),
    [
      "#!/bin/bash",
      "args=()",
      "for arg do",
      '  case "$arg" in',
      '    alias.swarmready-admin=*) arg=${arg/exec git /exec "$WORKTREE_BLOCK_GIT" } ;;',
      "  esac",
      '  args+=("$arg")',
      "done",
      'exec "$WORKTREE_REAL_GIT" "${args[@]}"',
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  const preload = join(root, "stall-fs.mjs");
  writeFileSync(
    preload,
    `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const realpath = fs.realpathSync;
const stall = (read) => (path, ...args) => {
  if (path === process.env.WORKTREE_STALLED_PATH) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  return read(path, ...args);
};
fs.realpathSync = stall(realpath);
fs.realpathSync.native = stall(realpath.native);
syncBuiltinESMExports();\n`,
  );
  const output = execFileSync(
    process.execPath,
    [
      "--import",
      preload,
      join(import.meta.dirname, "../cli.ts"),
      "worktree",
      "inventory",
      "--repo-dir",
      repo,
      "--default-branch",
      "main",
      "--json",
    ],
    {
      cwd: repo,
      env: {
        ...env,
        PATH: bin + ":" + (process.env.PATH ?? ""),
        WORKTREE_REAL_GIT: execFileSync("sh", ["-c", "command -v git"], {
          encoding: "utf8",
        }).trim(),
        WORKTREE_STALL_FIFO: fifo,
        WORKTREE_BLOCK_GIT: blocker,
        WORKTREE_CHILD_PID_FILE: childPidFile,
        WORKTREE_STALLED_PATH: topic,
      },
      encoding: "utf8",
      timeout: 8000,
    },
  );
  const { data } = JSON.parse(output) as {
    data: { path: string; verdict: string; reason: string }[];
  };
  assert.equal(data.find((row) => row.path === topic)?.reason, "worktree-lock");
  assert.equal(data.find((row) => row.path === other)?.reason, "unreadable-git-identity");
  assert.ok(data.every((row) => row.verdict === "keep"));
  // The timed-out lookup kills its child instead of leaving it blocked.
  const child = Number(readFileSync(childPidFile, "utf8"));
  const alive = () => {
    try {
      process.kill(child, 0);
      return true;
    } catch {
      return false;
    }
  };
  const deadline = Date.now() + 5000;
  while (alive() && Date.now() < deadline)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  assert.equal(alive(), false);
});

void test("WL-unreadable-git-identity detects a shared admin from a non-UTF-8 checkout", (t) => {
  // capability: This fixture needs a filesystem that preserves non-UTF-8 filenames.
  if (process.platform !== "linux") {
    t.skip("This fixture requires Linux support for non-UTF-8 filenames");
    return;
  }
  const { repo, root, topic, git, rows } = fixture(t);
  const other = join(root, "other");
  git("worktree", "add", "--detach", other);
  const path = Buffer.concat([Buffer.from(join(root, "bytes")), Buffer.from([255, 10])]);
  const pointer = Buffer.concat([path, Buffer.from("/.git")]);
  renameSync(topic, path);
  writeFileSync(
    join(repo, ".git", "worktrees", "child", "gitdir"),
    Buffer.concat([pointer, Buffer.from("\n")]),
  );
  writeFileSync(pointer, "gitdir: ../repo/.git/worktrees/other\n");

  const linked = rows().filter((row) => row.path !== repo);
  assert.equal(linked.length, 2);
  assert.equal(
    linked.find((row) => row.path === "bytes:" + path.toString("hex"))?.reason,
    "non-utf8-registration",
  );
  assert.equal(linked.find((row) => row.path === other)?.reason, "unreadable-git-identity");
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
  assert.equal(paths[2].path, "bytes:" + badPath.toString("hex"));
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
  assert.equal(branches[2].branch, "bytes:626164ff");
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
  const contract = (
    JSON.parse(cli(root, "contract", "--json")) as {
      data: { version: number; capabilities: string[]; reasons: string[]; invalidUtf8: string };
    }
  ).data;
  assert.equal(contract.version, 1);
  assert.deepEqual(contract.capabilities, ["inventory"]);
  assert.equal(contract.invalidUtf8, "bytes:<hex>");
  for (const row of entries) assert.ok(contract.reasons.includes(row.reason));
});

void test("WL-unreadable-git-identity rejects both registrations sharing a detached checkout", (t) => {
  const { root, repo, topic, git, rows } = fixture(t);
  git("-C", topic, "switch", "--detach");
  const other = join(root, "other");
  git("worktree", "add", "--detach", other);
  renameSync(topic, join(root, "saved"));
  symlinkSync(other, topic);
  const entries = rows();
  assert.equal(entries.length, 3);
  for (const entry of entries.filter((row) => row.path !== repo)) {
    assert.equal(entry.reason, "unreadable-git-identity");
    assert.match(entry.next, /rev-parse --absolute-git-dir/u);
  }
  assert.ok(existsSync(join(other, ".git")));

  writeFileSync(join(repo, ".git", "worktrees", "child", "gitdir"), join(other, ".git") + "\n");
  const samePath = rows().filter((row) => row.path === other);
  assert.equal(samePath.length, 2);
  assert.equal(new Set(samePath.map((row) => row.id)).size, 2);
  for (const entry of samePath) assert.equal(entry.reason, "unreadable-git-identity");
});

const relativeConfig = ["-c", "worktree.useRelativePaths=true"];
for (const variant of ["swap", "alias"]) {
  void test(
    "WL-unreadable-git-identity keeps both relative registrations after " + variant,
    async (t) => {
      const { repo, root, topic, git, rows } = fixture(t, relativeConfig);
      const admin = join(repo, ".git", "worktrees", "child");
      const back = readFileSync(join(admin, "gitdir"), "utf8").trimEnd();
      // capability: Older Git versions ignore worktree.useRelativePaths and write absolute paths.
      if (isAbsolute(back)) {
        t.skip("Git does not support worktree.useRelativePaths");
        return;
      }
      git("-C", topic, "switch", "--detach");
      const other = join(root, "harness", "other");
      git(...relativeConfig, "worktree", "add", "--detach", other);
      assert.ok(rows().every((row) => row.reason !== "unreadable-git-identity"));

      if (variant === "swap") {
        const { verified } = await import("./identity.ts");
        const { registrations } = await import("./registrations.ts");
        const { inspectGit } = await import("./git.ts");
        const listed = inspectGit(repo, ["worktree", "list", "--porcelain", "-z"]);
        const entry = registrations(listed).find((row) => row.path === topic);
        assert.ok(entry);
        const common = join(repo, ".git");
        assert.notEqual(verified(entry, topic, common, inspectGit), false);
        writeFileSync(join(topic, ".git"), readFileSync(join(other, ".git")));
        // Check the back-pointer independently of the inventory's shared-admin guard.
        assert.equal(verified(entry, topic, common, inspectGit), false);
      } else {
        renameSync(topic, join(root, "saved"));
        symlinkSync("other", topic);
      }

      const linked = rows().filter((row) => row.path !== repo);
      assert.equal(linked.length, 2);
      for (const row of linked) assert.equal(row.reason, "unreadable-git-identity");
      assert.equal(new Set(linked.map((row) => row.id)).size, 2);
    },
  );
}

void test("WL-unreadable-git-identity checks pointer type and admin location before Git", async (t) => {
  const { repo, topic, root, git } = fixture(t);
  const { verified } = await import("./identity.ts");
  const { registrations } = await import("./registrations.ts");
  const entry = registrations(Buffer.from(git("worktree", "list", "--porcelain", "-z")))[1];
  assert.ok(entry);
  const pointer = join(topic, ".git");
  const common = join(repo, ".git");
  const saved = join(root, "saved");
  const unexpected = (): never => assert.fail("invalid pointers must fail before running Git");
  renameSync(pointer, saved);
  symlinkSync(saved, pointer);
  assert.equal(verified(entry, topic, common, unexpected), false);
  rmSync(pointer);
  const outside = join(root, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "gitdir"), pointer + "\n");
  writeFileSync(pointer, "gitdir: " + outside + "\n");
  assert.equal(verified(entry, topic, common, unexpected), false);
});

void test("worktree next commands identify the inspection or policy retry", (t) => {
  const { repo, topic, list, rows } = fixture(t);
  assert.match(list()[1]?.next ?? "", /--default-branch/u);
  assert.match(
    rows(repo, "--protected-pattern", "release/*")[1]?.next ?? "",
    /PROTECTED_PATTERN_1/u,
  );
  assert.match(rows(topic)[1]?.next ?? "", /cd .*&& swarmready worktree inventory/u);
  assert.match(
    rows(repo, "--protected-ref", "refs/heads/topic")[1]?.next ?? "",
    /show-ref --verify refs\/heads\/topic/u,
  );
  assert.match(rows()[0]?.next ?? "", /rev-parse --git-common-dir/u);
  assert.match(rows()[1]?.next ?? "", /worktree inventory/u);
});

void test("inventory fails closed when a gate was added after generation", (t) => {
  const { root, repo } = fixture(t);
  const src = join(root, "src");
  cpSync(join(import.meta.dirname, ".."), src, { recursive: true });
  writeFileSync(join(src, "worktree/gates/extra.ts"), "export const gate = {};");
  assert.throws(
    () =>
      execFileSync(process.execPath, [join(src, "cli.ts"), "worktree", "inventory", "--json"], {
        cwd: repo,
        env,
      }),
    (error: unknown) => {
      assert.match(String((error as { stdout: Buffer }).stdout), /WORKTREE_GATE_INDEX/u);
      return true;
    },
  );
});
