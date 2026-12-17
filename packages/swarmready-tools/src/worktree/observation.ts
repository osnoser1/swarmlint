import { readFileSync, readdirSync, readlinkSync } from "node:fs";

import { observe } from "./git.ts";

interface View {
  paths: string[];
  complete: boolean;
}
interface Proc {
  read: (path: string) => string;
  list: (path: string) => string[];
  link: (path: string) => string;
}
const proc: Proc = {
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
  const pids = fs.list("/proc");
  let complete = fullView(fs, pids);
  function link(path: string) {
    try {
      const name = fs.link(path);
      if (name.startsWith("/")) paths.push(name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") complete = false;
    }
  }
  for (const pid of pids) {
    if (!/^\d+$/u.test(pid) || Number(pid) === process.pid) continue;
    const dir = "/proc/" + pid;
    link(dir + "/cwd");
    try {
      for (const fd of fs.list(dir + "/fd")) link(dir + "/fd/" + fd);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") complete = false;
    }
  }
  return { paths, complete };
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

export function processObservation(source?: () => string[]): () => View {
  let result: View | undefined;
  return () => {
    try {
      result ??= source
        ? { paths: source(), complete: true }
        : process.platform === "linux"
          ? linuxPaths()
          : macPaths();
    } catch {
      result = { paths: [], complete: false };
    }
    return result;
  };
}
