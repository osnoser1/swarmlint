import { lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

import { readOptional } from "../shared/files.ts";
import type { inspectGit } from "./git.ts";
import type { Registration } from "./registrations.ts";

export function canonicalCheckout(path: string): string {
  return realpathSync(path);
}

export function verified(
  entry: Registration,
  target: string,
  common: string,
  git: typeof inspectGit,
): string | false {
  const pointer = join(target, ".git");
  const stat = lstatSync(pointer);
  if (!stat.isFile() || !(stat.mode & 0o444)) return false;
  const link = readOptional(pointer);
  if (link === undefined || !link.startsWith("gitdir: ")) return false;
  const admin = realpathSync(resolve(target, link.slice(8).replace(/\n$/u, "")));
  if (dirname(admin) !== join(common, "worktrees")) return false;
  const back = readOptional(join(admin, "gitdir"))?.replace(/\n$/u, "");
  if (back === undefined || back === "") return false;
  // Absolute admin records retain the registered spelling, even for a valid alias.
  if (isAbsolute(back) && back !== join(entry.path, ".git")) return false;
  if (realpathSync(resolve(admin, back)) !== pointer) return false;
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
  const ref = entry.branch === null ? "HEAD" : "refs/heads/" + entry.branch;
  return actual.equals(Buffer.from([target, admin, common, entry.head, ref, ""].join("\n")))
    ? admin
    : false;
}
