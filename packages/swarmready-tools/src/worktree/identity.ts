import { lstatSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

import { readOptional } from "../shared/files.ts";
import type { inspectGit } from "./git.ts";
import type { Candidate } from "./identity-batch.ts";
import type { Registration } from "./registrations.ts";

// Resolve the way Git does: a relative path joins the physical directory
// before symlinks are resolved, so link/.. follows the link.
function physical(base: string, path: string): string {
  return realpathSync.native(isAbsolute(path) ? path : base + "/" + path);
}

// The classifier's tolerant reading never authorizes a checkout by itself.
// Verification requires the strict layout and the same admin directory.
export function verified(
  entry: Registration,
  expected: Candidate,
  common: string,
  git: typeof inspectGit,
): string | false {
  const { target } = expected;
  const pointer = join(target, ".git");
  const stat = lstatSync(pointer);
  if (!stat.isFile() || !(stat.mode & 0o444)) return false;
  const link = readOptional(pointer);
  if (link === undefined || !link.startsWith("gitdir: ")) return false;
  const admin = physical(target, link.slice(8).replace(/\n$/u, ""));
  if (admin !== expected.admin || dirname(admin) !== join(common, "worktrees")) return false;
  const back = readOptional(join(admin, "gitdir"))?.replace(/\n$/u, "");
  if (back === undefined || back === "") return false;
  // Absolute admin records retain the registered spelling, even for a valid alias.
  if (isAbsolute(back) && back !== join(entry.path, ".git")) return false;
  if (physical(admin, back) !== pointer) return false;
  const actual = git(target, [
    "rev-parse",
    "--path-format=absolute",
    "--show-toplevel",
    "--absolute-git-dir",
    "--git-common-dir",
    "HEAD",
    "--symbolic-full-name",
    "HEAD",
  ]);
  // A different directory at the same path changes the device or inode.
  const current = statSync(admin, { bigint: true });
  if (String(current.dev) !== expected.dev || String(current.ino) !== expected.ino) return false;
  const ref = entry.branch === null ? "HEAD" : "refs/heads/" + entry.branch;
  return actual.equals(Buffer.from([target, admin, common, entry.head, ref, ""].join("\n")))
    ? admin
    : false;
}
