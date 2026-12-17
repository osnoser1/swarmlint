import { readFileSync, readdirSync, readlinkSync, statSync } from "node:fs";
import { dirname } from "node:path";

import { observe } from "./git.ts";
import { parseMounts, mountMatcher, type Match } from "./mounts.ts";
import type { View } from "./observation.ts";

interface Identity {
  dev: bigint;
  ino: bigint;
}
interface Proc {
  read: (path: string) => string;
  list: (path: string) => string[];
  link: (path: string) => string;
  stat: (path: string) => Identity;
  privatePath?: (target: string) => boolean;
}
function privatePath(target: string) {
  const owner = statSync(target).uid;
  for (let path = target; path !== "/"; path = dirname(path)) {
    const s = statSync(path);
    if (s.uid !== owner || (s.mode & 0o011) !== 0) continue;
    const acl = observe(["getfacl", "-cp", "--", path], 2000);
    if (/^user::[rwx-]{3}\ngroup::[rwx-]{3}\nother::[rwx-]{3}\n+$/u.test(acl.output)) return true;
  }
  return false;
}
// Keep procfs names byte-for-byte for matching. Native stat requires a string.
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const proc: Proc = {
  read: (path) => readFileSync(path, "latin1"),
  list: (path) => readdirSync(path),
  link: (path) => readlinkSync(path, { encoding: "buffer" }).toString("latin1"),
  stat: (path) => {
    const name = /[\u0080-\u00ff]/u.test(path) ? utf8.decode(Buffer.from(path, "latin1")) : path;
    const s = statSync(name, { bigint: true });
    return { dev: s.dev, ino: s.ino };
  },
  privatePath,
};
function fullView(fs: Proc, pids: string[], info: string): boolean {
  try {
    const self = String(process.pid);
    if (!pids.includes(self) || !pids.includes("1")) return false;
    const status = fs
      .read("/proc/self/status")
      .split("\n")
      .find((line) => line.startsWith("NSpid:"));
    if (status?.slice(6).trim() !== self) return false;
    // A private procfs can report only the innermost PID. Check Linux's reserved
    // PROC_PID_INIT_INO as well, even when a container has its own PID 1.
    if (fs.link("/proc/self/ns/pid") !== "pid:[4026531836]") return false;
    const mounts = info.split("\n").filter((line) => line.split(" ")[4] === "/proc");
    return (
      mounts.length === 1 &&
      mounts.every(
        (line) =>
          line.includes(" - proc ") &&
          !line
            .split(/[ ,]/u)
            .some(
              (option) =>
                option === "subset=pid" ||
                (option.startsWith("hidepid=") &&
                  option !== "hidepid=off" &&
                  option !== "hidepid=0"),
            ),
      )
    );
  } catch {
    return false;
  }
}
const deleted = " (deleted)";
function nonPath(name: string) {
  return (
    !name.startsWith("/") ||
    /^\/(?:memfd:|dmabuf:|(?:SYSV[0-9a-fA-F]{8}|dev\/zero|drm mm object|anon_hugepage|\[aio\]|secretmem) \(deleted\)$)/u.test(
      name,
    )
  );
}
function gone(error: unknown) {
  return ["ENOENT", "ESRCH", "EINVAL"].includes((error as NodeJS.ErrnoException).code ?? "");
}
interface Reader {
  dir: string;
  root: string;
}
interface Task extends Reader {
  files: boolean;
  cwd: string;
}
interface Permission {
  other: boolean;
  name: string;
  userService: boolean;
}
const defaults = ["ssh-agent", "gpg-agent", "sshd-session", "systemd", "(sd-pam)"];
function permission(fs: Proc, dir: string): Permission {
  const status = fs.read(dir + "/status");
  const uid = /^Uid:\s*(\d+)/mu.exec(status)?.[1];
  const name = /^Name:\s*([^\n]+)/mu.exec(status)?.[1];
  if (uid === undefined || name === undefined) throw new Error("Unknown process owner");
  return {
    other: uid !== String(process.getuid?.()),
    name,
    userService:
      name === "systemd" &&
      fs
        .read(dir + "/cmdline")
        .split("\0")
        .includes("--user"),
  };
}
function scan(fs: Proc) {
  const pids = fs.list("/proc");
  const info = fs.read("/proc/self/mountinfo");
  const own = parseMounts(info);
  let complete = fullView(fs, pids, info) && own.some((m) => m.point === "/");
  const inspector = fs.stat("/proc/self/root"),
    rootId = fs.stat("/");
  if (inspector.dev !== rootId.dev || inspector.ino !== rootId.ino) complete = false;
  // A chrooted reader sees only part of its namespace. Prefer a live task at /.
  const readers = new Map<string, Reader>();
  const self = fs.link("/proc/self/ns/mnt");
  readers.set(self, { dir: "/proc/self", root: "/" });
  const tasks: Task[] = [];
  const denied = new Map<string, Permission>();
  const paths = new Set<string>();
  const unverified = new Set<bigint>();
  const tables = [own];
  const snapshots = new Map<string, string>([["/proc/self/mountinfo", info]]);
  function failure(dir: string, error: unknown) {
    if (gone(error)) return;
    if (
      (error as NodeJS.ErrnoException).code !== "EACCES" &&
      (error as NodeJS.ErrnoException).code !== "EPERM"
    ) {
      complete = false;
      return;
    }
    if (denied.has(dir)) return;
    try {
      denied.set(dir, permission(fs, dir));
    } catch {
      complete = false;
    }
  }
  for (const pid of pids) {
    if (!/^\d+$/u.test(pid) || Number(pid) === process.pid) continue;
    const base = "/proc/" + pid;
    let tids: string[];
    try {
      tids = fs.list(base + "/task");
    } catch (error) {
      failure(base, error);
      continue;
    }
    let live = false;
    for (const tid of [pid, ...tids.filter((t) => t !== pid)]) {
      if (tid === pid && !tids.includes(pid)) continue;
      const dir = base + "/task/" + tid;
      try {
        const cwd = fs.link(dir + "/cwd"),
          ns = fs.link(dir + "/ns/mnt"),
          root = fs.link(dir + "/root");
        const previous = readers.get(ns);
        if (!previous || (previous.root !== "/" && root === "/")) readers.set(ns, { dir, root });
        tasks.push({ dir, cwd, root, files: tid === pid || !live });
        if (tid === pid) live = true;
      } catch (error) {
        failure(dir, error);
      }
    }
  }
  for (const [ns, reader] of readers) {
    if (ns === self) continue;
    const path = reader.dir + "/mountinfo";
    try {
      const raw = fs.read(path);
      tables.push(parseMounts(raw, reader.root));
      snapshots.set(path, raw);
    } catch {
      complete = false;
    }
  }
  function add(name: string) {
    if (nonPath(name)) return;
    paths.add(name);
    if (name.endsWith(deleted)) paths.add(name.slice(0, -deleted.length));
  }
  // Inherited descriptors can still use the inspector's coordinates after pivot_root.
  // Detached mounts can have plausible names in neither root. Compare magic links
  // and retry once before marking that device uncertain.
  const resolved = new Map<string, Identity>();
  function inspect(dir: string, link: string, first?: string) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const path = attempt === 0 && first !== undefined ? first : fs.link(link);
        if (nonPath(path)) return;
        add(path);
        if (path.endsWith(deleted)) return;
        let ref: Identity;
        try {
          ref = fs.stat(link);
        } catch (error) {
          if (gone(error)) {
            if (attempt === 1) complete = false;
            continue;
          }
          throw error;
        }
        for (const candidate of [path, dir + "/root" + path]) {
          try {
            const found =
              (attempt === 0 ? resolved.get(candidate) : undefined) ?? fs.stat(candidate);
            if (candidate === path) resolved.set(path, found);
            if (found.dev === ref.dev && found.ino === ref.ino) return;
          } catch {
            continue;
          }
        }
        if (attempt === 1) unverified.add(ref.dev);
      } catch (error) {
        if (!gone(error)) failure(dir, error);
        return;
      }
    }
  }
  for (const { dir, root, cwd, files } of tasks) {
    inspect(dir, dir + "/root", root);
    inspect(dir, dir + "/cwd", cwd);
    if (!files) continue;
    inspect(dir, dir + "/exe");
    try {
      for (const fd of fs.list(dir + "/fd")) inspect(dir, dir + "/fd/" + fd);
    } catch (error) {
      failure(dir, error);
    }
    try {
      for (const line of fs.read(dir + "/maps").split("\n")) {
        const at = line.indexOf(" /");
        if (at < 0) continue;
        const path = line.slice(at + 1);
        add(path);
        if (path.includes("\\012")) add(path.replaceAll("\\012", "\n"));
      }
    } catch (error) {
      failure(dir, error);
    }
  }
  let changed = false;
  for (const [file, raw] of snapshots) {
    try {
      if (fs.read(file) !== raw) changed = true;
    } catch {
      changed = true;
    }
  }
  const ancestors = new Set<string>();
  for (const path of paths) {
    for (let p = path; !ancestors.has(p); p = dirname(p)) {
      ancestors.add(p);
      if (p === "/") break;
    }
  }
  const matchMounts = mountMatcher(own, tables, ancestors);
  function match(target: string, allow = defaults): Match {
    const path = Buffer.from(target).toString("latin1");
    const verdict = matchMounts(path);
    if (verdict.active || verdict.uncertain !== undefined) return verdict;
    if (unverified.size && unverified.has(fs.stat(path).dev)) verdict.uncertain = target;
    let privacy: boolean | undefined;
    for (const { other, name, userService } of denied.values()) {
      if (other) {
        privacy ??= !verdict.exposed && fs.privatePath?.(target) === true;
        if (privacy) continue;
      } else if (allow.includes(name) && (name !== "systemd" || userService)) continue;
      verdict.uncertain = name;
      break;
    }
    return verdict;
  }
  return {
    paths: [...paths],
    complete: complete && !changed && denied.size === 0,
    changed,
    match,
    partial: !complete || changed,
  };
}
export function linuxPaths(fs: Proc = proc): View {
  try {
    const view = scan(fs);
    return view.changed ? scan(fs) : view;
  } catch {
    return { paths: [], complete: false };
  }
}
