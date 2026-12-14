import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(new URL("./overlap.ts", import.meta.url));

function fixture(t: TestContext) {
  const cwd = mkdtempSync(path.join(tmpdir(), "swarmready-overlap-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" });
  git("init", "-b", "main");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "commit.gpgsign=false",
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "user.email=noreply@example.invalid",
    "commit",
    "--allow-empty",
    "-m",
    "base",
  );
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/heads/main");
  git("switch", "-c", "feature");
  const calls = path.join(cwd, ".git", "calls");
  const gh = path.join(cwd, ".git", "gh");
  writeFileSync(
    gh,
    '#!/bin/sh\nprintf "%s\\n" "$@" >> "$CALLS"\nprintf "%s" "$RESPONSE"\nexit "$GH_STATUS"\n',
    { mode: 0o755 },
  );
  return {
    cwd,
    git,
    run(response: unknown, status = 0) {
      return spawnSync(process.execPath, [entry], {
        cwd,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${path.dirname(gh)}:${process.env.PATH ?? ""}`,
          CALLS: calls,
          RESPONSE: JSON.stringify(response),
          GH_STATUS: String(status),
        },
      });
    },
    calls: () => readFileSync(calls, "utf8").match(/^graphql$/gmu)?.length,
  };
}

const page = (nodes: unknown[], hasNextPage = false) => ({ nodes, pageInfo: { hasNextPage } });
const response = (nodes: unknown[], incomplete = false) => ({
  data: { repository: { nameWithOwner: "example/project", pullRequests: page(nodes, incomplete) } },
});
const pull = (number: number, paths: string[], headRefName = "other") => ({
  number,
  headRefName,
  headRepository: { nameWithOwner: "example/project" },
  files: page(paths.map((pathname) => ({ path: pathname }))),
});

void test("reports overlapping pulls in descending order and excludes its own pull", (t) => {
  const repo = fixture(t);
  for (const file of ["a", "b", "c", "line\nbreak"])
    writeFileSync(path.join(repo.cwd, file), "new");
  repo.git("add", "a", "b");
  repo.git(
    "-c",
    "user.name=Test",
    "-c",
    "commit.gpgsign=false",
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "user.email=noreply@example.invalid",
    "commit",
    "-m",
    "change",
  );
  repo.git("add", "c");
  const result = repo.run(
    response([pull(2, ["a"]), pull(7, ["c", "b", "line\nbreak"]), pull(8, ["a"], "feature")]),
  );
  assert.equal(result.status, 0);
  assert.equal(result.stderr, "");
  const lines = result.stdout.trimEnd().split("\n");
  assert.equal(lines.length, 2);
  assert.match(lines[0] ?? "", /#7.*"b", "c", "line\\nbreak".*gh pr diff 7/u);
  assert.match(lines[1] ?? "", /#2.*"a".*gh pr diff 2/u);
  assert.equal(repo.calls(), 1);
});

void test("excludes the current pull by commit on a renamed branch and detached HEAD", (t) => {
  const repo = fixture(t);
  writeFileSync(path.join(repo.cwd, "a"), "new");
  const headRefOid = repo.git("rev-parse", "HEAD").toString().trim();
  const current = { ...pull(1, ["a"], "remote-feature"), headRefOid };
  const other = pull(2, ["a"]);
  const fork = {
    ...pull(3, ["a"], "remote-feature"),
    headRefOid,
    headRepository: { nameWithOwner: "fork/project" },
  };

  repo.git("branch", "-m", "local-feature");
  const renamed = repo.run(response([current, other, fork]));
  assert.equal(renamed.status, 0);
  assert.doesNotMatch(renamed.stdout, /#1\b/u);
  assert.match(renamed.stdout, /#2\b/u);
  assert.match(renamed.stdout, /#3\b/u);

  repo.git("switch", "--detach");
  const detached = repo.run(response([current, other, fork]));
  assert.deepEqual([detached.status, detached.stdout, detached.stderr], [0, renamed.stdout, ""]);
});

void test("excludes same-repository ancestors ahead of base but reports other overlaps", (t) => {
  const repo = fixture(t);
  const base = repo.git("rev-parse", "main").toString().trim();
  const commit = (message: string) =>
    repo.git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=noreply@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "--allow-empty",
      "-m",
      message,
    );
  writeFileSync(path.join(repo.cwd, "a"), "new");
  repo.git("add", "a");
  commit("remote PR head");
  const headRefOid = repo.git("rev-parse", "HEAD").toString().trim();
  commit("unpushed work");
  repo.git("branch", "-m", "renamed");
  repo.git("switch", "-c", "unrelated", "main");
  commit("unrelated work");
  const unrelatedHead = repo.git("rev-parse", "HEAD").toString().trim();
  repo.git("switch", "renamed");
  const result = repo.run(
    response([
      { ...pull(1, ["a"], "remote-feature"), headRefOid },
      { ...pull(2, ["a"]), headRefOid: base },
      { ...pull(3, ["a"]), headRefOid, headRepository: { nameWithOwner: "fork/project" } },
      { ...pull(4, ["a"]), headRefOid: unrelatedHead },
      { ...pull(5, ["a"]), headRefOid: "f".repeat(40) },
    ]),
  );
  assert.equal(result.status, 0);
  assert.doesNotMatch(result.stdout, /#1\b/u);
  for (const number of [2, 3, 4, 5]) assert.match(result.stdout, new RegExp(`#${number}\\b`, "u"));
  assert.equal(result.stderr, "");
});

void test("excludes stack parents even after the parent branch advances", (t) => {
  const repo = fixture(t);
  repo.git("branch", "-m", "stack1");
  writeFileSync(path.join(repo.cwd, "a"), "parent");
  repo.git("add", "a");
  const commit = (message: string) =>
    repo.git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=noreply@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "--allow-empty",
      "-m",
      message,
    );
  commit("parent");
  const parentHead = repo.git("rev-parse", "HEAD").toString().trim();
  repo.git("switch", "-c", "stack2");
  commit("child");
  assert.equal(repo.git("merge-base", "--is-ancestor", parentHead, "HEAD").length, 0);
  const child = { ...pull(2, ["a"], "stack2"), baseRefName: "stack1" };
  const parent = { ...pull(1, ["a"], "stack1"), baseRefName: "main", headRefOid: parentHead };
  assert.doesNotMatch(repo.run(response([parent, child])).stdout, /#1\b/u);
  repo.git("switch", "stack1");
  commit("parent advanced");
  const advanced = repo.git("rev-parse", "HEAD").toString().trim();
  repo.git("switch", "stack2");
  const result = repo.run(
    response([
      { ...parent, headRefOid: advanced },
      child,
      pull(3, ["a"], "unrelated"),
      { ...pull(4, ["a"], "stack1"), headRepository: { nameWithOwner: "fork/project" } },
    ]),
  );
  assert.doesNotMatch(result.stdout, /#1\b/u);
  assert.match(result.stdout, /#3\b/u);
  assert.match(result.stdout, /#4\b/u);
});

void test("walks parent chains safely when branch bases form a cycle", (t) => {
  const repo = fixture(t);
  writeFileSync(path.join(repo.cwd, "a"), "new");
  const result = repo.run(
    response([
      { ...pull(1, ["a"], "feature"), baseRefName: "stack1" },
      { ...pull(2, ["a"], "stack1"), baseRefName: "stack2" },
      { ...pull(3, ["a"], "stack2"), baseRefName: "stack1" },
      pull(4, ["a"], "unrelated"),
    ]),
  );
  assert.equal(result.status, 0);
  assert.doesNotMatch(result.stdout, /#2\b|#3\b/u);
  assert.match(result.stdout, /#4\b/u);
});

void test("bounds file and pull output even when results are incomplete", (t) => {
  const repo = fixture(t);
  const paths = ["a", "b", "c", "d", "e", "f", "g"];
  for (const file of paths) writeFileSync(path.join(repo.cwd, file), "new");
  const pulls = Array.from({ length: 10 }, (_, index) => pull(index + 1, paths));
  const result = repo.run(response(pulls, true));
  assert.equal(result.status, 0);
  const lines = result.stdout.trimEnd().split("\n");
  assert.equal(lines.length, 9);
  assert.match(
    lines[0] ?? "",
    /#1 shares "a", "b", "c", "d", "e" \+2 more.*gh pr diff 1.*rebase/iu,
  );
  assert.match(lines[7] ?? "", /#8\b/u);
  assert.match(lines[8] ?? "", /\+2 more PRs$/u);
  assert.match(result.stderr, /^.*incomplete.*\n$/u);
});

void test("is silent for disjoint pulls and does not query a clean branch", (t) => {
  const repo = fixture(t);
  const clean = repo.run(response([]));
  assert.deepEqual([clean.status, clean.stdout, clean.stderr], [0, "", ""]);
  writeFileSync(path.join(repo.cwd, "a"), "new");
  const disjoint = repo.run(response([pull(1, ["b"])]));
  assert.deepEqual([disjoint.status, disjoint.stdout, disjoint.stderr], [0, "", ""]);
  assert.equal(repo.calls(), 1);
});

void test("reports API failure and incomplete pages as one nonblocking advisory each", (t) => {
  const repo = fixture(t);
  writeFileSync(path.join(repo.cwd, "a"), "new");
  const unavailable = repo.run({}, 1);
  assert.equal(unavailable.status, 0);
  assert.match(unavailable.stderr, /^.*unreadable.*\n$/u);
  const partial = repo.run(response([pull(1, ["a"]), { ...pull(2, []), files: null }], true));
  assert.equal(partial.status, 0);
  assert.match(partial.stdout, /#1/u);
  assert.match(partial.stderr, /^.*incomplete.*\n$/u);
  assert.equal(repo.calls(), 2);
});
