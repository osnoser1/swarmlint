import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";

import { git } from "./git.ts";

export function fixture(test: TestContext): string {
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), "swarmready-research-test-"));
  test.after(() => rmSync(dir, { force: true, recursive: true }));
  return dir;
}

export function write(root: string, name: string, contents: string): string {
  const file = path.join(root, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, contents);
  return file;
}

export function repoFixture(
  dir: string,
  files: Record<string, string>,
): { repo: string; commit: string } {
  const repo = path.join(dir, "target");
  mkdirSync(repo);
  git(repo, "init", "--initial-branch=trunk");
  git(repo, "config", "user.name", "Fixture");
  git(repo, "config", "user.email", "noreply@example.invalid");
  for (const [file, text] of Object.entries(files)) write(repo, file, text);
  git(repo, "add", ".");
  git(
    repo,
    "-c",
    "commit.gpgsign=false",
    "-c",
    "core.hooksPath=/dev/null",
    "commit",
    "-m",
    "Fixture",
  );
  const commit = git(repo, "rev-parse", "HEAD").trim();
  git(repo, "update-ref", "refs/remotes/origin/trunk", commit);
  git(repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
  return { repo, commit };
}
