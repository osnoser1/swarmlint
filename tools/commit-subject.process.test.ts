import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { runCommand } from "./git.ts";

const cli = fileURLToPath(new URL("./commit-subject.ts", import.meta.url));

await test("shallow range failure explains how to recover", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "swarmready-shallow-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, "source");
  git(root, "init", "-b", "main", source);
  git(source, "config", "user.name", "Fixture");
  git(source, "config", "user.email", ["fixture", "example.org"].join("@"));
  git(source, "commit", "--allow-empty", "-m", "Base");
  const base = runCommand("git", ["rev-parse", "HEAD"], source).stdout.trim();
  git(source, "commit", "--allow-empty", "-m", "Change");
  const clone = path.join(root, "clone");
  git(root, "clone", "--depth=1", `file://${source}`, clone);
  const args = [cli, "--commit-range", `${base}..HEAD`];
  const failure = runCommand(process.execPath, args, clone);
  assert.equal(failure.status, 2);
  assert.match(
    failure.stderr,
    /^swarmready-check\(commit-subject\): .*git fetch --unshallow.*\n$/u,
  );
  git(clone, "fetch", "--unshallow");
  assert.deepEqual(runCommand(process.execPath, args, clone), {
    status: 0,
    stdout: "",
    stderr: "",
  });
});

function git(cwd: string, ...args: string[]): string {
  const result = runCommand("git", args, cwd);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

await test("range mode validates only introduced commits and catches merges by ancestry", async (t) => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "swarmready-subject-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  git(cwd, "init", "-b", "base");
  git(cwd, "config", "user.name", "Fixture");
  git(cwd, "config", "user.email", ["fixture", "example.org"].join("@"));
  git(cwd, "commit", "--allow-empty", "-m", "Legacy base subject");
  git(cwd, "switch", "-c", "feature");
  git(cwd, "commit", "--allow-empty", "-m", "A single commit with no type");
  const valid = runCommand(process.execPath, [cli, "--commit-range", "base..HEAD"], cwd);
  assert.deepEqual(valid, { status: 0, stdout: "", stderr: "" });
  const missing = runCommand(process.execPath, [cli, "--commit-range", "missing..HEAD"], cwd);
  assert.equal(missing.status, 2);
  assert.equal(
    missing.stderr,
    "swarmready-check(commit-subject): Git could not read the range. Fetch both endpoints and retry.\n",
  );
  function withTypes(title: string) {
    return spawnSync(
      process.execPath,
      [cli, "--commit-range", "base..HEAD", `--pr-title=${title}`],
      {
        cwd,
        encoding: "utf8",
        env: { ...process.env, SWARMREADY_COMMIT_TYPES: "fix, feat" },
      },
    );
  }
  const wrongCommit = withTypes("fix: ignored PR title");
  assert.equal(wrongCommit.status, 1);
  assert.match(wrongCommit.stderr, /^swarmready-check\(commit-subject\): [a-f0-9]+: /u);
  assert.match(wrongCommit.stderr, /select reword/u);
  git(cwd, "commit", "--amend", "--allow-empty", "-m", "fix(core)!: preserve the change");
  assert.equal(withTypes("A PR title with no type").status, 0);
  git(cwd, "commit", "--allow-empty", "-m", "An intermediate commit with no type");
  assert.equal(withTypes("fix: land this change").status, 0);
  const wrongTitle = withTypes("docs: land this change");
  assert.equal(wrongTitle.status, 1);
  assert.match(wrongTitle.stderr, /^swarmready-check\(commit-subject\): /u);
  assert.match(wrongTitle.stderr, /Edit the pull request title/u);
  git(cwd, "commit", "--allow-empty", "-m", "fixup! fix(core)!: preserve the change");
  git(cwd, "commit", "--allow-empty", "-m", "squash! fix(core)!: preserve the change");
  git(cwd, "commit", "--allow-empty", "-m", "amend! fix(core)!: preserve the change");
  git(cwd, "switch", "base");
  git(cwd, "commit", "--allow-empty", "-m", "Another legacy base subject");
  git(cwd, "switch", "feature");
  git(cwd, "merge", "base", "-m", "fix: disguise the merge");
  const invalid = runCommand(process.execPath, [cli, "--commit-range", "base..HEAD"], cwd);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /git rebase -i --autosquash <base>\./u);
  assert.match(invalid.stderr, /without the merge commit/u);
  assert.equal(invalid.stderr.trim().split("\n").length, 4);
  for (const line of invalid.stderr.trim().split("\n")) {
    assert.match(line, /^swarmready-check\(commit-subject\): [a-f0-9]+: /u);
  }
});

await test("range mode can allow a base merge while checking autosquash markers and PR titles", async (t) => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "swarmready-merge-subject-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  git(cwd, "init", "-b", "main");
  git(cwd, "config", "user.name", "Fixture");
  git(cwd, "config", "user.email", ["fixture", "example.org"].join("@"));
  git(cwd, "commit", "--allow-empty", "-m", "Base");
  git(cwd, "switch", "-c", "feature");
  git(cwd, "commit", "--allow-empty", "-m", "fix: preserve the change");
  git(cwd, "switch", "main");
  git(cwd, "commit", "--allow-empty", "-m", "Advance the base");
  git(cwd, "switch", "feature");
  git(cwd, "merge", "--no-edit", "main");
  assert.equal(
    runCommand("git", ["log", "-1", "--format=%s"], cwd).stdout.trim(),
    "Merge branch 'main' into feature",
  );

  const args = [cli, "--commit-range", "main..HEAD"];
  const merge = runCommand(process.execPath, args, cwd);
  assert.equal(merge.status, 1);
  assert.match(merge.stderr, /git rebase --force-rebase --no-rebase-merges <base>[^\n]*\n$/u);

  const allowMerges = [...args, "--allow-merge-commits"];
  assert.deepEqual(runCommand(process.execPath, allowMerges, cwd), {
    status: 0,
    stdout: "",
    stderr: "",
  });

  const wrongTitle = spawnSync(process.execPath, [...allowMerges, "--pr-title=Untyped title"], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, SWARMREADY_COMMIT_TYPES: "fix" },
  });
  assert.equal(wrongTitle.status, 1);
  assert.match(wrongTitle.stderr, /Edit the pull request title/u);

  git(cwd, "commit", "--amend", "--allow-empty", "-m", "fixup! Merge main into feature");
  const marked = git(cwd, "rev-parse", "--short", "HEAD");
  assert.deepEqual(runCommand(process.execPath, args, cwd), {
    status: 1,
    stdout: "",
    stderr: `swarmready-check(commit-subject): ${marked}: Rebase the branch onto the base with git rebase --force-rebase --no-rebase-merges <base> to replay its changes without the merge commit.\n`,
  });
});

await test("linear marker diagnostics and default usage match the original output", async (t) => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "swarmready-linear-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  git(cwd, "init", "-b", "main");
  git(cwd, "config", "user.name", "Fixture");
  git(cwd, "config", "user.email", ["fixture", "example.org"].join("@"));
  git(cwd, "commit", "--allow-empty", "-m", "Base");
  git(cwd, "switch", "-c", "feature");
  const markers = ["fixup!", "squash!", "amend!"].map((prefix) => {
    git(cwd, "commit", "--allow-empty", "-m", `${prefix} Change the feature`);
    return git(cwd, "rev-parse", "--short", "HEAD");
  });
  const args = [cli, "--commit-range", "main..HEAD"];
  const expected = {
    status: 1,
    stdout: "",
    stderr: markers
      .reverse()
      .map(
        (id) =>
          `swarmready-check(commit-subject): ${id}: Fold the temporary commit with git rebase -i --autosquash <base>.\n`,
      )
      .join(""),
  };
  assert.deepEqual(runCommand(process.execPath, args, cwd), expected);
  assert.deepEqual(runCommand(process.execPath, [...args, "--allow-merge-commits"], cwd), expected);

  const usage =
    "node tools/commit-subject.ts --commit-range <base>..<head> [--pr-title=<title>] | --message <file>";
  assert.deepEqual(runCommand(process.execPath, [cli], cwd), {
    status: 2,
    stdout: "",
    stderr: `swarmready-check(commit-subject): Usage: ${usage}\n`,
  });
  assert.deepEqual(runCommand(process.execPath, [cli, "--commit-range", "main...HEAD"], cwd), {
    status: 2,
    stdout: "",
    stderr: `swarmready-check(commit-subject): Supply one base..head range. Usage: ${usage}\n`,
  });
});

await test("only the opt-in range check rejects an empty range", async (t) => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "swarmready-empty-range-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  git(cwd, "init", "-b", "main");
  git(cwd, "config", "user.name", "Fixture");
  git(cwd, "config", "user.email", ["fixture", "example.org"].join("@"));
  git(cwd, "commit", "--allow-empty", "-m", "Base");

  const args = [cli, "--commit-range", "main..HEAD"];
  assert.deepEqual(runCommand(process.execPath, args, cwd), {
    status: 0,
    stdout: "",
    stderr: "",
  });
  assert.deepEqual(runCommand(process.execPath, [...args, "--allow-merge-commits"], cwd), {
    status: 1,
    stdout: "",
    stderr:
      "swarmready-check(commit-subject): The range has no introduced commits. Verify both endpoints and use git reflog to find the previous tip if the branch was moved.\n",
  });
});

await test("the printed repair preserves trees across merge histories", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "swarmready-merge-repair-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const cases = [
    "marked merge with advanced base",
    "later merges with their own changes",
    "marker on a merged side branch",
    "octopus with its own changes",
    "fixup before a base merge",
    "commit-msg hook rejects the repair",
    "pre-commit hook moves ORIG_HEAD and rejects the repair",
    "missing base revision",
    "unfilled repair subject",
    "autosquash marker used as the repair subject",
  ];
  for (const [index, scenario] of cases.entries()) {
    await t.test(scenario, () => {
      const cwd = path.join(root, String(index));
      git(root, "init", "-b", "main", cwd);
      git(cwd, "config", "user.name", "Fixture");
      git(cwd, "config", "user.email", ["fixture", "example.org"].join("@"));
      git(cwd, "commit", "--allow-empty", "-m", "Base");
      const fork = git(cwd, "rev-parse", "HEAD");
      git(cwd, "switch", "-c", "feature");
      git(cwd, "commit", "--allow-empty", "-m", "fix: change the feature");

      function advanceBase(name: string): string {
        git(cwd, "switch", "main");
        commitWithFile("base.txt", name);
        const tip = git(cwd, "rev-parse", "HEAD");
        git(cwd, "switch", "feature");
        return tip;
      }

      function commitWithFile(file: string, subject: string): string {
        writeFileSync(path.join(cwd, file), subject + "\n");
        git(cwd, "add", file);
        git(cwd, "commit", "-m", subject);
        return git(cwd, "rev-parse", "--short", "HEAD");
      }

      const markers: string[] = [];
      let parent = fork;
      if (scenario === "marker on a merged side branch") {
        git(cwd, "switch", "-c", "side", fork);
        markers.push(commitWithFile("side.txt", "amend! Change the side branch"));
        git(cwd, "switch", "feature");
        git(cwd, "merge", "--no-ff", "--no-commit", "side");
        commitWithFile("side-merge.txt", "Merge the side branch");
        advanceBase("Advance the unmerged base");
      } else if (scenario === "octopus with its own changes") {
        git(cwd, "switch", "-c", "side", fork);
        commitWithFile("side.txt", "Change the side branch");
        git(cwd, "switch", "feature");
        parent = advanceBase("Prepare the octopus base parent");
        git(cwd, "merge", "--no-commit", "main", "side");
        commitWithFile("octopus.txt", "Merge main and side");
        assert.equal(git(cwd, "rev-list", "--parents", "-1", "HEAD").split(" ").length, 4);
        markers.push(commitWithFile("fixup.txt", "fixup! fix: change the feature"));
      } else if (scenario === "fixup before a base merge") {
        git(cwd, "commit", "--allow-empty", "-m", "fixup! fix: change the feature");
        markers.push(git(cwd, "rev-parse", "--short", "HEAD"));
        parent = advanceBase("Prepare the base merge");
        git(cwd, "merge", "--no-edit", "main");
      } else {
        parent = advanceBase("Prepare the marked merge");
        git(cwd, "merge", "--no-commit", "main");
        markers.push(commitWithFile("marked-merge.txt", "squash! fix: change the feature"));
        if (scenario === "later merges with their own changes") {
          parent = advanceBase("Prepare the later base merge");
          git(cwd, "merge", "--no-commit", "main");
          commitWithFile("later-base-merge.txt", "Merge main again");
          git(cwd, "switch", "-c", "side", fork);
          commitWithFile("side.txt", "Change the side branch");
          git(cwd, "switch", "feature");
          git(cwd, "merge", "--no-commit", "side");
          commitWithFile("later-side-merge.txt", "Merge the side branch");
          markers.unshift(commitWithFile("fixup.txt", "fixup! fix: change the feature"));
        }
        commitWithFile("finish.txt", "Finish the feature");
        advanceBase("Advance the base after the merges");
      }

      const oldTip = git(cwd, "rev-parse", "HEAD");
      const before = git(cwd, "rev-parse", "HEAD^{tree}");
      const baseRef = scenario === "marked merge with advanced base" ? "main^" : "main";
      const base = git(cwd, "rev-parse", baseRef);
      const args = [
        cli,
        "--commit-range",
        `${baseRef}..HEAD`,
        "--allow-merge-commits",
        "--pr-title=fix: preserve the feature",
      ];
      const env = {
        ...process.env,
        SWARMREADY_COMMIT_TYPES: scenario === "unfilled repair subject" ? "" : "fix",
        GIT_EDITOR: "true",
      };
      const failure = spawnSync(process.execPath, args, { cwd, env, encoding: "utf8" });
      assert.equal(failure.status, 1, failure.stderr);
      assert.equal(failure.stdout, "");
      const lines = failure.stderr.trimEnd().split("\n");
      const command = lines[0]?.match(/\. On the clean PR branch, run (.+)$/u)?.[1];
      assert.ok(command !== undefined, failure.stderr);
      assert.deepEqual(
        lines,
        markers.map(
          (id) =>
            `swarmready-check(commit-subject): ${id}: Replace <type>: <subject> with a valid conventional subject and save it in the file located by git rev-parse --git-path SWARMREADY_SQUASH_MSG. On the clean PR branch, run ${command}`,
        ),
      );
      assert.ok(command.includes(`git merge-base ${base} HEAD`), command);

      const rejectMessage = scenario === "commit-msg hook rejects the repair";
      const moveOrigHead = scenario === "pre-commit hook moves ORIG_HEAD and rejects the repair";
      if (rejectMessage || moveOrigHead) {
        const hooks = path.join(cwd, ".git", "hooks");
        git(cwd, "config", "core.hooksPath", hooks);
        writeFileSync(
          path.join(hooks, rejectMessage ? "commit-msg" : "pre-commit"),
          rejectMessage
            ? "#!/bin/sh\necho 'repair rejected by commit-msg' >&2\nexit 1\n"
            : "#!/bin/sh\ngit reset --hard HEAD || exit 2\necho 'repair rejected after reset' >&2\nexit 1\n",
          { mode: 0o755 },
        );
      }
      const subject =
        scenario === "unfilled repair subject"
          ? "<type>: <subject>"
          : scenario === "autosquash marker used as the repair subject"
            ? "fixup! fix: change the feature"
            : `fix: don't expand "$(git branch --show-current)"`;
      const subjectFile = git(cwd, "rev-parse", "--git-path", "SWARMREADY_SQUASH_MSG");
      writeFileSync(path.resolve(cwd, subjectFile), subject + "\n");
      const missingBase = scenario === "missing base revision";
      const result = spawnSync(
        "sh",
        ["-c", missingBase ? command.replace(base, "0".repeat(base.length)) : command],
        { cwd, encoding: "utf8", env },
      );
      assert.equal(git(cwd, "rev-parse", "HEAD^{tree}"), before);
      assert.equal(git(cwd, "status", "--porcelain"), "");
      const after = spawnSync(process.execPath, args, { cwd, env, encoding: "utf8" });
      if (missingBase) {
        assert.equal(result.status, 128, result.stderr);
        assert.equal(git(cwd, "rev-parse", "HEAD"), oldTip);
        assert.equal(after.status, 1, after.stderr);
        assert.equal(after.stderr, failure.stderr);
        return;
      }
      assert.equal(result.status, rejectMessage || moveOrigHead ? 1 : 0, result.stderr);
      if (rejectMessage) assert.match(result.stderr, /repair rejected by commit-msg/u);
      if (moveOrigHead) {
        assert.match(result.stderr, /repair rejected after reset/u);
        assert.equal(git(cwd, "rev-parse", "ORIG_HEAD"), git(cwd, "rev-parse", "HEAD"));
      }
      assert.equal(git(cwd, "log", "-1", "--format=%s"), subject);
      assert.equal(
        git(cwd, "rev-list", "--parents", "-1", "HEAD"),
        `${git(cwd, "rev-parse", "HEAD")} ${parent}`,
      );
      if (scenario === "unfilled repair subject") {
        assert.equal(after.status, 1, after.stderr);
        assert.match(after.stderr, /valid conventional subject/u);
        return;
      }
      if (scenario === "autosquash marker used as the repair subject") {
        assert.equal(after.status, 1, after.stderr);
        assert.match(after.stderr, /Fold the temporary commit/u);
        return;
      }
      assert.equal(after.status, 0, after.stderr);
      assert.equal(after.stdout + after.stderr, "");
    });
  }
});

await test("message mode detects markers after Git cleanup and ignores scissors content", async (t) => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "swarmready-message-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  git(cwd, "init");
  git(cwd, "config", "core.commentChar", ";");
  git(cwd, "config", "commit.cleanup", "strip");
  const message = path.join(cwd, "message");
  await writeFile(message, '; comment\n\nRevert "fix: preserve the change"\n');
  assert.deepEqual(runCommand(process.execPath, [cli, "--message", message], cwd), {
    status: 0,
    stdout: "",
    stderr: "",
  });
  const incompatible = runCommand(
    process.execPath,
    [cli, "--message", message, "--allow-merge-commits"],
    cwd,
  );
  assert.equal(incompatible.status, 2);
  assert.match(incompatible.stderr, /Usage:/u);
  await writeFile(message, "; comment\n\nfixup! Preserve the change\n");
  const temporary = runCommand(process.execPath, [cli, "--message", message], cwd);
  assert.equal(temporary.status, 1);
  assert.match(temporary.stderr, /git commit --amend/u);
  assert.doesNotMatch(temporary.stderr, /git rebase -i --autosquash/u);
  git(cwd, "config", "commit.cleanup", "scissors");
  await writeFile(
    message,
    "; ------------------------ >8 ------------------------\nfixup! hidden\n",
  );
  const ignored = runCommand(process.execPath, [cli, "--message", message], cwd);
  assert.deepEqual(ignored, { status: 0, stdout: "", stderr: "" });
});

await test("default policy accepts the recent origin/main subjects", async (t) => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "swarmready-history-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  git(cwd, "init", "-b", "base");
  git(cwd, "config", "user.name", "Fixture");
  git(cwd, "config", "user.email", ["fixture", "example.org"].join("@"));
  git(cwd, "commit", "--allow-empty", "-m", "Base");
  git(cwd, "switch", "-c", "feature");
  // Snapshot of git log -30 --format=%s at origin/main (18825f0).
  const history = await readFile(new URL("./commit-subject-history.txt", import.meta.url), "utf8");
  for (const subject of history.trimEnd().split("\n")) {
    git(cwd, "commit", "--allow-empty", "-m", subject);
    const result = spawnSync(
      process.execPath,
      [cli, "--commit-range", "HEAD^..HEAD", "--pr-title=Sentence case PR"],
      {
        cwd,
        encoding: "utf8",
        env: { ...process.env, SWARMREADY_COMMIT_TYPES: "" },
      },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout + result.stderr, "");
  }
});
