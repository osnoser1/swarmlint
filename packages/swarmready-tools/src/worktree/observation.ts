import { readdirSync, readlinkSync } from "node:fs";

import { observe } from "./git.ts";

function linuxPaths() {
  const paths: string[] = [];
  let complete = true;
  function link(path: string) {
    try {
      const name = readlinkSync(path);
      if (name.startsWith("/")) paths.push(name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") complete = false;
    }
  }
  const pids = readdirSync("/proc");
  if (!pids.includes(String(process.pid))) throw new Error("Missing procfs");
  for (const pid of pids) {
    if (!/^\d+$/u.test(pid) || Number(pid) === process.pid) continue;
    const dir = "/proc/" + pid;
    link(dir + "/cwd");
    try {
      for (const fd of readdirSync(dir + "/fd")) link(dir + "/fd/" + fd);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") complete = false;
    }
  }
  return { paths, complete };
}

function macPaths() {
  const output = observe(["/usr/sbin/lsof", "-nP", "-w", "-F0pn", "-p", "^" + process.pid], 5000);
  const paths = output
    .split("\0")
    .filter((field) => field.startsWith("n/"))
    .map((field) => field.slice(1));
  return { paths, complete: paths.length > 0 && !output.includes("Permission denied") };
}

export function processObservation(
  source?: () => string[],
): () => { paths: string[]; complete: boolean } {
  let result: { paths: string[]; complete: boolean } | undefined;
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
