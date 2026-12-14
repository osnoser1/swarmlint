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
