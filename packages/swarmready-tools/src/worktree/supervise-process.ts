import {
  closeSync,
  fstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";

import type { ResolvedProgram } from "./git-program.ts";
import { launchObserver } from "./git.ts";

const limit = 16 * 1024 * 1024;

// The native runtime cannot release a pipe before EOF. Check the kernel's
// mount table before touching the directory. Even statfs on an arbitrary
// temporary directory can stall. Reject missing or stacked mounts.
export function requireTmpfs(mountinfo: string): void {
  const mounts = mountinfo.split("\n").filter((line) => line.split(" ")[4] === "/dev/shm");
  if (mounts.length !== 1 || mounts[0]?.split(" - ")[1]?.startsWith("tmpfs ") !== true)
    throw new Error("Missing tmpfs");
}
function resultFile(): number {
  requireTmpfs(readFileSync("/proc/self/mountinfo", "latin1"));
  const dir = mkdtempSync("/dev/shm/swarmready-");
  let fd: number | undefined;
  try {
    fd = openSync(join(dir, "result"), "wx+", 0o600);
    rmSync(dir, { recursive: true, force: true });
    return fd;
  } catch (error) {
    if (fd !== undefined) closeSync(fd);
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}
function contents(fd: number): Buffer | undefined {
  const size = fstatSync(fd).size;
  if (size > limit) return undefined;
  const data = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const count = readSync(fd, data, offset, size - offset, offset);
    if (count === 0) return undefined;
    offset += count;
  }
  return data;
}

// Accept only a complete result and a successful exit within one deadline.
// A blocked child can retain stdout after SIGKILL. Release it without waiting.
export function superviseProcess(
  executable: ResolvedProgram,
  args: string[],
  timeout = 2000,
  native = process.argv[0] === "scriptc",
): Promise<Buffer | undefined> {
  const deadline = performance.now() + timeout;
  return new Promise<Buffer | undefined>((resolve) => {
    let file: number | undefined;
    let child: ReturnType<typeof launchObserver> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    let exited = false;
    let ended = native;
    let size = 0;
    const chunks: Buffer[] = [];
    function finish(success: boolean) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child?.stdout?.destroy();
      if (child && !exited) {
        child.unref();
        try {
          child.kill("SIGKILL");
        } catch {
          // The scan still fails if signalling fails.
        }
      }
      let result: Buffer | undefined;
      try {
        if (success && performance.now() < deadline)
          result = file === undefined ? Buffer.concat(chunks) : contents(file);
      } catch {
        result = undefined;
      }
      try {
        if (file !== undefined) closeSync(file);
      } catch {
        result = undefined;
      }
      resolve(performance.now() < deadline ? result : undefined);
    }
    try {
      if (native) file = resultFile();
      child = launchObserver(executable, args, file ?? "pipe");
    } catch {
      finish(false);
      return;
    }
    timer = setTimeout(() => finish(false), Math.max(0, deadline - performance.now()));
    child.once("error", () => finish(false));
    child.once("exit", (code) => {
      exited = true;
      if (code !== 0 || ended) finish(code === 0);
    });
    if (!native) {
      const stream = child.stdout;
      if (!stream) return finish(false);
      stream.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > limit) finish(false);
        else chunks.push(chunk);
      });
      stream.once("error", () => finish(false));
      stream.once("end", () => {
        ended = true;
        if (exited) finish(true);
      });
    }
  });
}

export interface Descriptors {
  list: () => string[];
  flags: (fd: number) => string;
  close: (fd: number) => void;
}
const procDescriptors: Descriptors = {
  list: () => readdirSync("/proc/self/fd"),
  flags: (fd) => readFileSync("/proc/self/fdinfo/" + fd, "latin1"),
  close: (fd) => {
    closeSync(fd);
  },
};
// O_CLOEXEC in the octal flags of /proc/self/fdinfo.
const closeOnExec = 0o2000000;
// Call first in a supervised child. Node marks inherited descriptors
// close-on-exec at startup; the native runtime passes them to its children.
// Close every descriptor above stderr without that flag, so a blocked child
// holds no descriptor of the caller's callers. Linux only.
export function closeInherited(fds: Descriptors = procDescriptors): void {
  if (process.platform !== "linux" && fds === procDescriptors) return;
  for (const name of fds.list()) {
    const fd = Number(name);
    if (!Number.isInteger(fd) || fd < 3) continue;
    let flags: string | undefined;
    try {
      flags = /^flags:\s+([0-7]+)$/mu.exec(fds.flags(fd))?.[1];
    } catch {
      // The listing's own directory descriptor is already closed.
      continue;
    }
    if (flags !== undefined && (Number.parseInt(flags, 8) & closeOnExec) === 0) fds.close(fd);
  }
}
