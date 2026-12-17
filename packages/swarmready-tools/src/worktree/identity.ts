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
  if (path === undefined) return rawCheckoutAdmin(checkout).admin;
  const canonical = realpathSync.native(path, "buffer");
  const target = utf8Path(canonical);
  if (target === undefined) return rawCheckoutAdmin(checkout).admin;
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
    // Git reads the path as a C string.
    const nul = bytes.indexOf(0);
    if (nul !== -1 && nul < length) length = nul;
    const text = bytes.toString("latin1", 0, length);
    if (!text.startsWith("gitdir: ")) return undefined;
    const link = text.slice(8);
    if (link === "") return undefined;
    const admin = utf8Path(Buffer.from(link, "latin1"));
    if (admin === undefined) return rawCheckoutAdmin(checkout).admin;
    return realpathSync.native(isAbsolute(admin) ? admin : target + "/" + admin, "latin1");
  } finally {
    closeSync(fd);
  }
}

function utf8Path(bytes: Buffer): string | undefined {
  const path = bytes.toString("utf8");
  return Buffer.from(path).equals(bytes) ? path : undefined;
}

// Classify a checkout path that the lookup could not enter. Exit 3 only when
// the path is confirmed absent or its mount is disconnected; any other errno,
// including EACCES and EPERM on an ancestor, leaves admin sharing unknown.
const classifyUnenterable = `const fs = require("node:fs");
const path = Buffer.from(process.argv[1].split("\\\\0").slice(1).map((o) => parseInt(o, 8)));
let code = 125;
try {
  if (!fs.statSync(path).isDirectory()) code = 3;
} catch (error) {
  if (["ENOENT", "ENOTDIR", "ELOOP", "ENAMETOOLONG", "ENOTCONN"].includes(error.code)) code = 3;
}
process.exit(code);`;

// The native filesystem runtime requires UTF-8 paths. Git's absolute admin
// path is canonical and can contain raw bytes.
function rawCheckoutAdmin(path: Buffer): { target?: string; admin?: string; unknown?: true } {
  // Resolve the checkout and its pointer inside Git's deadline. Pass the path
  // as octal data and preserve any final newlines when the shell decodes it.
  let octal = "";
  for (const byte of path) octal += "\\0" + byte.toString(8).padStart(3, "0");
  let output: Buffer;
  let status = 0;
  try {
    output = inspectGit("/", [
      "-c",
      // The waiting shell can exit on timeout even if its child is stuck in filesystem I/O.
      // On SIGTERM it kills the child so an interruptible wait cannot outlive the lookup.
      // The inner rev-parse only discovers an admin path, including on mounts with foreign UIDs.
      // After cd succeeds every ancestor is searchable, so a missing .git is absent; mark it
      // with an extra NUL. Any failure with a present pointer leaves sharing unknown.
      'alias.swarmready-admin=!f() { path=$(printf "%b." "$1"); trap \'kill -KILL $pid 2>/dev/null; exit 143\' TERM; (p=${path%.}; cd -P "$p" || exec "$2" -e "$3" "$1"; printf "%s\\000" "$PWD"; [ -e .git ] || [ -L .git ] || printf "\\000"; exec git -c "safe.directory=*" rev-parse --absolute-git-dir) & pid=$!; wait $pid; }; f',
      "swarmready-admin",
      octal,
      process.execPath,
      classifyUnenterable,
    ]);
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & {
      status?: number;
      signal?: string | null;
      stdout?: Buffer;
    };
    if (
      typeof failure.status !== "number" ||
      (failure.signal !== null && failure.signal !== undefined) ||
      failure.code === "ETIMEDOUT"
    )
      throw error;
    status = failure.status;
    output = failure.stdout ?? Buffer.alloc(0);
  }
  const separator = output.indexOf(0);
  // Exit 3: the checkout is confirmed absent or disconnected, so nobody reaches an admin through it.
  if (separator === -1) return status === 3 ? {} : { unknown: true };
  const target = utf8Path(output.subarray(0, separator));
  const pointerAbsent = output[separator + 1] === 0;
  const admin = output.toString("latin1", separator + (pointerAbsent ? 2 : 1)).replace(/\n$/u, "");
  if (status !== 0) {
    if (pointerAbsent) return target === undefined ? {} : { target };
    // A present pointer that Git cannot resolve may still reach any admin for its owner.
    return target === undefined ? { unknown: true } : { target, unknown: true };
  }
  return { ...(target === undefined ? {} : { target }), ...(admin === "" ? {} : { admin }) };
}

const absent = new Set(["ENOENT", "ENOTDIR", "ELOOP", "ENAMETOOLONG"]);

export function sharedAdmins(entries: readonly { raw: string; locked: boolean }[]): {
  shared: Set<number>;
  lockedTargets: Map<number, string>;
  unknownAt?: number | undefined;
} {
  const firstByAdmin = new Map<string, number>();
  const shared = new Set<number>();
  const lockedTargets = new Map<number, string>();
  let uncertain = false;
  let unknownAt: number | undefined;
  for (const [index, entry] of entries.entries()) {
    try {
      let admin: string | undefined;
      if (entry.locked) {
        const lookup = rawCheckoutAdmin(Buffer.from(entry.raw, "latin1"));
        if (lookup.target !== undefined) lockedTargets.set(index, lookup.target);
        if (lookup.unknown === true)
          throw Object.assign(new Error("Unknown locked checkout admin"), { code: "EACCES" });
        admin = lookup.admin;
      } else admin = reachedAdmin(entry.raw);
      if (admin === undefined) continue;
      const first = firstByAdmin.get(admin);
      if (first === undefined) firstByAdmin.set(admin, index);
      else {
        shared.add(first);
        shared.add(index);
      }
    } catch (error) {
      // A timed-out or unreadable pointer may reach any administration directory.
      if (!absent.has((error as NodeJS.ErrnoException).code ?? "")) {
        uncertain = true;
        unknownAt = index;
        break;
      }
    }
  }
  return uncertain
    ? { shared: new Set(entries.keys()), lockedTargets, unknownAt }
    : { shared, lockedTargets };
}

export function verified(
  entry: Registration,
  target: string,
  common: string,
  git: typeof inspectGit,
): string | false {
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
  return actual.equals(Buffer.from([target, admin, common, entry.head, ref, ""].join("\n")))
    ? admin
    : false;
}
