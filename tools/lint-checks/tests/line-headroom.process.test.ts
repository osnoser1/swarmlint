import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { runCommandAsync } from "../../git.ts";

const script = fileURLToPath(new URL("../line-headroom.ts", import.meta.url));

await test("missing merge base is quiet in shallow CI unless verbose", (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "swarmready-shallow-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "source");
  const cwd = path.join(root, "clone");
  mkdirSync(source);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: source, encoding: "utf8" });
  git("init", "-q");
  writeFileSync(path.join(source, "base.ts"), "// base\n");
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-qm", "base");
  execFileSync("git", ["clone", "-q", "--depth", "1", `file://${source}`, cwd]);
  const run = (ci: string | undefined, directory: string, ...args: string[]) => {
    const env = { ...process.env };
    if (ci === undefined) delete env.CI;
    else env.CI = ci;
    return spawnSync(process.execPath, [script, ...args], {
      cwd: directory,
      encoding: "utf8",
      env,
    });
  };
  const quiet = run("true", cwd);
  assert.equal(quiet.status, 0);
  assert.equal(quiet.stdout, "");
  assert.equal(quiet.stderr, "");
  for (const result of [
    run("true", cwd, "--verbose"),
    run(undefined, cwd),
    run("false", cwd),
    run("0", cwd),
    run("true", source),
  ]) {
    assert.equal(result.status, 0);
    assert.equal(result.stdout, "");
    assert.match(
      result.stderr,
      /^swarmready-check\(line-headroom\): skipped.*git fetch origin main.*--base[^\n]*\n$/u,
    );
  }
});

await test("advises once per changed source at or above 90% of its configured limit", (t) => {
  const cwd = mkdtempSync(path.join(os.tmpdir(), "swarmready-headroom-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
  const write = (file: string, contents: string) => writeFileSync(path.join(cwd, file), contents);
  const run = (...args: string[]) => {
    const result = spawnSync(process.execPath, [script, ...args], {
      cwd,
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "");
    return result.stderr;
  };

  assert.match(
    run(),
    /^swarmready-check\(line-headroom\): skipped.*git fetch origin main.*--base[^\n]*\n$/u,
  );
  git("init", "-q");
  write(".gitignore", "ignored.ts\n");
  write("unchanged.ts", "// unchanged\n".repeat(20));
  write("edited.ts", "// old\n");
  write("unstaged.ts", "// unstaged rename\n".repeat(20));
  write("removed.ts", "// removed\n".repeat(20));
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-qm", "base");
  assert.match(run(), /skipped.*git fetch origin main.*--base/u);
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const runWithLimit = () => run("--base", "origin/main", "--max", "10");
  assert.equal(run(), "");

  renameSync(path.join(cwd, "unstaged.ts"), path.join(cwd, "moved.ts"));
  git("mv", "unchanged.ts", "renamed.ts");
  write("below.ts", "// short\r\n".repeat(8));
  write("ignored.ts", "// ignored\n".repeat(20));
  write("notes.md", "notes\n".repeat(20));
  symlinkSync("renamed.ts", path.join(cwd, "link.ts"));
  rmSync(path.join(cwd, "removed.ts"));
  assert.equal(runWithLimit(), "");

  write("edited.ts", "// exact\r\n".repeat(9));
  git("add", "edited.ts");
  write("added.mts", "// long\n".repeat(10) + "// no trailing newline");
  const lines = runWithLimit().trimEnd().split("\n");
  assert.equal(lines.length, 2);
  assert.match(lines[0] ?? "", /^added\.mts: .*11\/10 lines.*Split by responsibility/u);
  assert.match(lines[1] ?? "", /^edited\.ts: .*9\/10 lines.*Split by responsibility/u);

  write(
    ".oxlintrc.json",
    JSON.stringify({
      rules: { "eslint/max-lines": ["error", { max: 400 }] },
      overrides: [
        { files: ["*.ts"], rules: { "eslint/max-lines": ["error", { max: 10 }] } },
        { files: ["below.ts"], rules: { "eslint/max-lines": "off" } },
      ],
    }),
  );
  write("below.ts", "// disabled\n".repeat(401));
  write("added.mts", "// exact under the default\n".repeat(360));
  const configured = run().trimEnd().split("\n");
  assert.equal(configured.length, 2);
  assert.match(configured[0] ?? "", /^added\.mts: .*360\/400 lines/u);
  assert.match(configured[1] ?? "", /^edited\.ts: .*9\/10 lines/u);

  write("renamed.ts", "// renamed and edited\n".repeat(20));
  assert.match(run(), /^renamed\.ts: .*20\/10 lines/mu);

  write(
    ".oxlintrc.json",
    JSON.stringify({
      rules: { "eslint/max-lines": ["error", { max: 400 }] },
      overrides: [{ files: ["numeric.mts"], rules: { "eslint/max-lines": ["error", 20] } }],
    }),
  );
  write("numeric.mts", "// numeric option form\n".repeat(19));
  assert.match(run(), /^numeric\.mts: .*19\/20 lines/mu);
});

await test("rename pairing skips special files and falls back when hashing times out", async (t) => {
  if (process.platform === "win32") return;
  const cwd = mkdtempSync(path.join(os.tmpdir(), "swarmready-headroom-fifo-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
  git("init", "-q");
  writeFileSync(path.join(cwd, "old.ts"), "// unchanged\n".repeat(20));
  git("add", "old.ts");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-qm", "base");
  const moved = 'moved"\\\nfile.ts';
  renameSync(path.join(cwd, "old.ts"), path.join(cwd, moved));
  execFileSync("mkfifo", ["probe.fifo"], { cwd });
  symlinkSync("probe.fifo", path.join(cwd, "aaa-probe.ts"));
  writeFileSync(path.join(cwd, "added.ts"), "// added\n".repeat(20));
  const run = () =>
    runCommandAsync(process.execPath, [script, "--base", "HEAD", "--max", "10"], cwd, 4_000);

  const regular = await run();
  assert.equal(regular.timedOut, false, "line-headroom blocked on a symlink to a FIFO");
  assert.equal(regular.status, 0, regular.stderr);
  assert.match(regular.stderr, /^added\.ts: .*20\/10 lines[^\n]*\n$/u);

  // A clean filter can block even after lstat confirmed a regular file.
  writeFileSync(path.join(cwd, ".gitattributes"), "added.ts filter=blocking\n");
  git("config", "filter.blocking.clean", "cat probe.fifo");
  const fallback = await run();
  assert.equal(fallback.timedOut, false, "line-headroom blocked on a clean filter");
  assert.equal(fallback.status, 0, fallback.stderr);
  assert.match(fallback.stderr, /^added\.ts: .*20\/10 lines/mu);
  assert.match(fallback.stderr, /^moved.*file\.ts: .*20\/10 lines/mu);
});

await test("hashes only regular source rename destinations", async (t) => {
  if (process.platform === "win32") return;
  const cwd = mkdtempSync(path.join(os.tmpdir(), "swarmready-headroom-rename-fifo-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
  execFileSync("mkfifo", ["target.fifo"], { cwd });
  writeFileSync(path.join(cwd, "old.ts"), "// exact rename\n".repeat(10));
  symlinkSync("target.fifo", path.join(cwd, "old.txt"));
  git("init", "-q");
  git("add", "old.ts", "old.txt");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-qm", "base");
  git("mv", "old.ts", "new.ts");
  git("mv", "old.txt", "new.txt");

  const result = await runCommandAsync(
    process.execPath,
    [script, "--base", "HEAD", "--max", "10"],
    cwd,
    4_000,
  );
  assert.equal(result.timedOut, false, "line-headroom exceeded the process deadline");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "", "an exact 10-line rename should remain silent");
});

await test("keeps advising when one changed source is unreadable or untracked output is large", async (t) => {
  if (process.platform === "win32" || process.getuid?.() === 0) return;
  const cwd = mkdtempSync(path.join(os.tmpdir(), "swarmready-headroom-io-"));
  t.after(() => {
    chmodSync(path.join(cwd, "locked.ts"), 0o644);
    rmSync(cwd, { recursive: true, force: true });
  });
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
  git("init", "-q");
  writeFileSync(path.join(cwd, "base.ts"), "// base\n");
  git("add", "base.ts");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-qm", "base");
  writeFileSync(path.join(cwd, "locked.ts"), "// locked\n".repeat(20));
  chmodSync(path.join(cwd, "locked.ts"), 0);
  writeFileSync(path.join(cwd, "zz.ts"), "// long\n".repeat(20));
  // More than 1 MiB of untracked paths exceeds execFileSync's default buffer.
  mkdirSync(path.join(cwd, "many"));
  const long = "x".repeat(200);
  for (let index = 0; index < 6_000; index += 1)
    writeFileSync(path.join(cwd, "many", `${long}-${index}.md`), "");
  const result = await runCommandAsync(
    process.execPath,
    [script, "--base", "HEAD", "--max", "10"],
    cwd,
    10_000,
  );
  assert.equal(result.status, 0, result.stderr);
  const lines = result.stderr.trimEnd().split("\n");
  assert.equal(lines.length, 2, result.stderr);
  assert.match(
    lines[0] ?? "",
    /^locked\.ts: .*cannot read the file \(EACCES\)\. Restore read access/u,
  );
  assert.match(lines[1] ?? "", /^zz\.ts: .*20\/10 lines/u);
});

await test("skips with a fix when Git blocks on a clean filter for a tracked file", async (t) => {
  if (process.platform === "win32") return;
  const cwd = mkdtempSync(path.join(os.tmpdir(), "swarmready-headroom-filter-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
  git("init", "-q");
  writeFileSync(path.join(cwd, "tracked.ts"), "// base\n");
  writeFileSync(path.join(cwd, ".gitattributes"), "tracked.ts filter=stall\n");
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-qm", "base");
  execFileSync("mkfifo", ["stall.fifo"], { cwd });
  git("config", "filter.stall.clean", "cat stall.fifo");
  writeFileSync(path.join(cwd, "tracked.ts"), "// edited\n".repeat(20));
  const result = await runCommandAsync(
    process.execPath,
    [script, "--base", "HEAD", "--max", "10"],
    cwd,
    20_000,
  );
  assert.equal(
    result.timedOut,
    false,
    "line-headroom blocked on a clean filter for a tracked file",
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.stderr,
    /^swarmready-check\(line-headroom\): skipped: git diff did not finish.*clean filter.*rerun pnpm lint\.\n$/u,
  );
});

await test("advises on exact renames that move a file under a new limit", (t) => {
  const cwd = mkdtempSync(path.join(os.tmpdir(), "swarmready-headroom-rename-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
  git("init", "-q");
  writeFileSync(path.join(cwd, "staged.txt"), "// staged\n".repeat(20));
  writeFileSync(path.join(cwd, "unstaged.txt"), "// unstaged\n".repeat(20));
  writeFileSync(path.join(cwd, "same.ts"), "// same limit\n".repeat(20));
  writeFileSync(
    path.join(cwd, ".oxlintrc.json"),
    JSON.stringify({
      rules: { "eslint/max-lines": ["error", { max: 10 }] },
      overrides: [{ files: ["loose/**"], rules: { "eslint/max-lines": ["error", { max: 400 }] } }],
    }),
  );
  mkdirSync(path.join(cwd, "loose"));
  writeFileSync(path.join(cwd, "loose", "big.ts"), "// big\n".repeat(20));
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-qm", "base");
  git("mv", "staged.txt", "staged.ts");
  renameSync(path.join(cwd, "unstaged.txt"), path.join(cwd, "unstaged.ts"));
  git("mv", "same.ts", "moved-same.ts");
  git("mv", "loose/big.ts", "tight.ts");
  const result = spawnSync(process.execPath, [script, "--base", "HEAD"], {
    cwd,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  const lines = result.stderr.trimEnd().split("\n");
  assert.equal(lines.length, 3, result.stderr);
  assert.match(lines[0] ?? "", /^staged\.ts: .*20\/10 lines/u);
  assert.match(lines[1] ?? "", /^tight\.ts: .*20\/10 lines/u);
  assert.match(lines[2] ?? "", /^unstaged\.ts: .*20\/10 lines/u);
});

await test("inherits limits and applies later overrides, including off", (t) => {
  const cwd = mkdtempSync(path.join(os.tmpdir(), "swarmready-headroom-extends-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
  git("init", "-q");
  writeFileSync(path.join(cwd, "base.ts"), "// base\n");
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-qm", "base");
  writeFileSync(
    path.join(cwd, "inherited.json"),
    JSON.stringify({
      rules: { "eslint/max-lines": ["error", 40] },
      overrides: [{ files: ["*.ts"], rules: { "max-lines": ["error", 20] } }],
    }),
  );
  writeFileSync(
    path.join(cwd, ".oxlintrc.json"),
    JSON.stringify({
      extends: ["./inherited.json"],
      rules: { "max-lines": ["error", 50] },
      overrides: [
        { files: ["disabled.ts"], rules: { "eslint/max-lines": "off" } },
        { files: ["custom.ts"], rules: { "eslint/max-lines": ["error", { max: 10 }] } },
      ],
    }),
  );
  for (const file of ["disabled.ts", "custom.ts", "inherited.ts", "default.mts"])
    writeFileSync(path.join(cwd, file), "// line\n".repeat(45));
  const result = spawnSync(process.execPath, [script, "--base", "HEAD"], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /^custom\.ts: .*45\/10 lines/mu);
  assert.match(result.stderr, /^inherited\.ts: .*45\/20 lines/mu);
  assert.match(result.stderr, /^default\.mts: .*45\/50 lines/mu);
  assert.doesNotMatch(result.stderr, /disabled\.ts/u);
});

await test("advises on a rename that only matches after a clean filter", (t) => {
  const cwd = mkdtempSync(path.join(os.tmpdir(), "swarmready-headroom-filtered-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
  git("init", "-q");
  writeFileSync(path.join(cwd, "old.ts"), "// first\n");
  writeFileSync(path.join(cwd, "staged-old.ts"), "// first\n// staged\n");
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-qm", "base");
  writeFileSync(path.join(cwd, ".git", "info", "attributes"), "*.ts filter=first\n");
  git("config", "filter.first.clean", "head -n 1");
  // Unstaged: Git pairs new.ts with old.ts because the filtered content matches.
  renameSync(path.join(cwd, "old.ts"), path.join(cwd, "new.ts"));
  writeFileSync(path.join(cwd, "new.ts"), "// first\n" + "// added\n".repeat(9));
  // Staged: the index holds the filtered blob, but the working file grew.
  git("mv", "staged-old.ts", "staged-new.ts");
  writeFileSync(path.join(cwd, "staged-new.ts"), "// first\n" + "// added\n".repeat(9));
  const result = spawnSync(process.execPath, [script, "--base", "HEAD", "--max", "10"], {
    cwd,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  const lines = result.stderr.trimEnd().split("\n");
  assert.equal(lines.length, 2, result.stderr);
  assert.match(lines[0] ?? "", /^new\.ts: .*10\/10 lines/u);
  assert.match(lines[1] ?? "", /^staged-new\.ts: .*10\/10 lines/u);
});
