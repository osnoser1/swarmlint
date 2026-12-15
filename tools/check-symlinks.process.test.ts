import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { checkRepositoryPrivacy } from "./check.ts";
import { runCommand } from "./git.ts";

function git(args: string[], cwd: string): void {
  const result = runCommand("git", args, cwd);
  assert.equal(result.status, 0, result.stderr || result.stdout);
}

await test("check privacy scan reads tracked symlink targets without following them", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "swarmready-symlinks-"));
  const previousTermsFile = process.env.SWARMREADY_PRIVATE_TERMS_FILE;
  t.after(async () => {
    if (previousTermsFile === undefined) delete process.env.SWARMREADY_PRIVATE_TERMS_FILE;
    else process.env.SWARMREADY_PRIVATE_TERMS_FILE = previousTermsFile;
    await rm(dir, { recursive: true, force: true });
  });

  const termsFile = path.join(dir, "private-terms.txt");
  const syntheticTerm = "synthetic-private-fixture-token";
  await writeFile(termsFile, `${syntheticTerm}\n`);
  process.env.SWARMREADY_PRIVATE_TERMS_FILE = termsFile;

  const repo = path.join(dir, "repo");
  await mkdir(path.join(repo, "target-dir"), { recursive: true });
  await writeFile(path.join(repo, "target-dir", "note.txt"), "public content\n");
  await writeFile(path.join(repo, "target-file.txt"), "public file\n");
  await symlink("target-dir", path.join(repo, "link-to-dir"));
  await symlink("target-file.txt", path.join(repo, "link-to-file"));
  await symlink("missing-target", path.join(repo, "broken-link"));

  git(["init", "-q"], repo);
  git(
    ["add", "target-dir/note.txt", "target-file.txt", "link-to-dir", "link-to-file", "broken-link"],
    repo,
  );

  const clean = await checkRepositoryPrivacy(repo);
  assert.equal(clean.skipped, false);
  assert.deepEqual(clean.errors, []);

  await symlink(`../${syntheticTerm}/secret`, path.join(repo, "leaking-link"));
  git(["add", "leaking-link"], repo);

  const leaking = await checkRepositoryPrivacy(repo);
  assert.equal(leaking.skipped, false);
  assert.equal(leaking.errors.length, 1);
  assert.match(
    leaking.errors[0] ?? "",
    /^leaking-link:1: swarmready-check\(privacy\): private term/u,
  );
});
