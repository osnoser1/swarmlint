import { readFileSync, readdirSync, readlinkSync, statSync } from "node:fs";
import { dirname } from "node:path";

import { observe } from "./git.ts";

export interface View {
  paths: string[];
  identities?: Set<string>;
  complete: boolean;
}
interface Identity {
  dev: bigint;
  ino: bigint;
}
function readIdentity(path: string): Identity {
  const stat = statSync(path, { bigint: true });
  return { dev: stat.dev, ino: stat.ino };
}
export function checkoutId(path: string): string {
  return fileId(readIdentity(path));
}
function fileId({ dev, ino }: Identity): string {
  return String(dev) + ":" + String(ino);
}
interface Proc {
  stat: (path: string) => Identity;
  read: (path: string) => string;
  list: (path: string) => string[];
  link: (path: string) => string;
}
const proc: Proc = {
  stat: readIdentity,
  read: (path) => readFileSync(path, "utf8"),
  list: (path) => readdirSync(path),
  link: (path) => readlinkSync(path),
};

function fullView(fs: Proc, pids: string[]): boolean {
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
    const mounts = fs
      .read("/proc/self/mountinfo")
      .split("\n")
      .filter((line) => line.split(" ")[4] === "/proc");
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
export function linuxPaths(fs: Proc = proc): View {
  const paths: string[] = [];
  const identities = new Set<string>();
  const pids = fs.list("/proc");
  let complete = fullView(fs, pids);

  function inspectTask(dir: string, scanFiles: boolean): boolean {
    const seen = new Set<string>();
    function inspectLink(path: string): boolean {
      try {
        const name = fs.link(path);
        if (!name.startsWith("/")) return true;
        paths.push(name);
        // Resolve ancestors in the task's mount namespace. Repeated descriptors
        // in the same task often share a directory or even the same file.
        for (let ancestor = name; !seen.has(ancestor); ancestor = dirname(ancestor)) {
          identities.add(fileId(fs.stat(dir + "/root" + ancestor)));
          seen.add(ancestor);
          if (ancestor === "/") break;
        }
        return true;
      } catch {
        complete = false;
        return false;
      }
    }
    const live = inspectLink(dir + "/cwd");
    if (scanFiles) {
      try {
        for (const fd of fs.list(dir + "/fd")) inspectLink(dir + "/fd/" + fd);
      } catch {
        complete = false;
        return false;
      }
    }
    return live;
  }

  for (const pid of pids) {
    if (!/^\d+$/u.test(pid) || Number(pid) === process.pid) continue;
    const tasks = "/proc/" + pid + "/task";
    try {
      const tids = fs.list(tasks);
      // A dead leader can expose an empty fd table while workers still use it.
      // Inspect every surviving task's descriptors when the leader is unavailable.
      const leader = tids.includes(pid) && inspectTask(tasks + "/" + pid, true);
      if (!leader) complete = false;
      for (const tid of tids) if (tid !== pid) inspectTask(tasks + "/" + tid, !leader);
    } catch {
      complete = false;
    }
  }
  return { paths, identities, complete };
}

export function macPaths(run: typeof observe = observe): View {
  const ps = run(["/bin/ps", "-A", "-o", "pid="], 5000);
  const { output } = run(["/usr/sbin/lsof", "-nP", "-w", "-F0pn", "-p", "^" + process.pid], 5000);
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const field of output.split(/\0\n?/u)) {
    if (field.startsWith("n/")) paths.push(field.slice(1));
    if (/^p\d+$/u.test(field)) seen.add(field.slice(1));
  }
  const pids = ps.output.trim().split(/\s+/u);
  return {
    paths,
    complete:
      paths.length > 0 &&
      !output.includes("Permission denied") &&
      pids.every((pid) => pid === String(ps.pid) || pid === String(process.pid) || seen.has(pid)),
  };
}

export function processObservation(source?: () => string[] | View): () => View {
  let result: View | undefined;
  return () => {
    try {
      if (!result) {
        const view = source ? source() : process.platform === "linux" ? linuxPaths() : macPaths();
        result = Array.isArray(view) ? { paths: view, complete: true } : view;
      }
    } catch {
      result = { paths: [], complete: false };
    }
    return result;
  };
}
