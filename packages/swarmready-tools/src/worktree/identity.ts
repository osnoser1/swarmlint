import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

import { readOptional } from "../shared/files.ts";
import { inspectGit } from "./git.ts";
import type { Registration } from "./registrations.ts";

export function canonicalCheckout(path: string): string {
  return realpathSync(path);
}

function checkoutAdmin(target: string): string | undefined {
  const pointer = join(target, ".git");
  const stat = lstatSync(pointer);
  if (!stat.isFile() || !(stat.mode & 0o444)) return undefined;
  const link = readOptional(pointer);
  if (link === undefined || !link.startsWith("gitdir: ")) return undefined;
  return realpathSync(resolve(target, link.slice(8).replace(/\n$/u, "")));
}

// Follow Git's pointer syntax for collision detection. Verification still
// requires the checkout's own regular gitfile and a matching back-pointer.
function reachedAdmin(raw: string): string | undefined {
  const checkout = Buffer.from(raw, "latin1");
  const path = utf8Path(checkout);
  if (path === undefined) return rawCheckoutAdmin(checkout);
  const canonical = realpathSync.native(path, "buffer");
  const target = utf8Path(canonical);
  if (target === undefined) return rawCheckoutAdmin(checkout);
  const pointer = join(target, ".git");
  const stat = statSync(pointer);
  if (stat.isDirectory()) return realpathSync.native(pointer, "latin1");
  if (!stat.isFile()) return undefined;

  const fd = openSync(pointer, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const file = fstatSync(fd);
    if (!file.isFile() || file.size > 1 << 20) return undefined;
    const bytes = Buffer.alloc(file.size);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (count === 0) break;
      length += count;
    }
    while (length > 0 && (bytes[length - 1] === 13 || bytes[length - 1] === 10)) length--;
    const text = bytes.toString("latin1", 0, length);
    if (!text.startsWith("gitdir: ")) return undefined;
    const link = text.slice(8);
    if (link === "") return undefined;
    const admin = utf8Path(Buffer.from(link, "latin1"));
    if (admin === undefined) return rawCheckoutAdmin(checkout);
    return realpathSync.native(isAbsolute(admin) ? admin : target + "/" + admin, "latin1");
  } finally {
    closeSync(fd);
  }
}

function utf8Path(bytes: Buffer): string | undefined {
  const path = bytes.toString("utf8");
  return Buffer.from(path).equals(bytes) ? path : undefined;
}

// The native filesystem runtime requires UTF-8 paths. Git's absolute admin
// path is canonical and can contain raw bytes.
function rawCheckoutAdmin(path: Buffer): string {
  // Pass raw bytes as octal data to a fixed Git alias. The dot preserves any
  // final newlines when the shell captures the decoded path.
  let octal = "";
  for (const byte of path) octal += "\\0" + byte.toString(8).padStart(3, "0");
  return inspectGit("/", [
    "-c",
    'alias.swarmready-admin=!f() { path=$(printf "%b." "$1"); exec git -C "${path%.}" rev-parse --absolute-git-dir; }; f',
    "swarmready-admin",
    octal,
  ])
    .toString("latin1")
    .replace(/\n$/u, "");
}

export function sharedAdmins(entries: readonly { raw: string }[]): Set<number> {
  const firstByAdmin = new Map<string, number>();
  const shared = new Set<number>();
  // Accepted risk: checkout filesystem reads can block on a stalled mount.
  // Git's timeout only covers Git processes. Inspect locked paths here too,
  // since their pointers can make an unlocked checkout share an admin directory.
  for (const [index, entry] of entries.entries()) {
    try {
      const admin = reachedAdmin(entry.raw);
      if (admin === undefined) continue;
      const first = firstByAdmin.get(admin);
      if (first === undefined) firstByAdmin.set(admin, index);
      else {
        shared.add(first);
        shared.add(index);
      }
    } catch {
      // The identity gate handles unreadable pointers.
    }
  }
  return shared;
}

export function verified(
  entry: Registration,
  target: string,
  common: string,
  git: typeof inspectGit,
): boolean {
  const pointer = join(target, ".git");
  const admin = checkoutAdmin(target);
  if (admin === undefined || dirname(admin) !== join(common, "worktrees")) return false;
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
  return actual.equals(Buffer.from([target, admin, common, entry.head, ref, ""].join("\n")));
}
