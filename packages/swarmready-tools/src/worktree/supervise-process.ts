import {
  closeSync,
  constants,
  fstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readlinkSync,
  readSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";

import type { ResolvedProgram } from "./git-program.ts";
import { launchObserver, protectTransports } from "./git.ts";
import { activeWitness, type HelperWitnessLaunch } from "./witness-context.ts";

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
    const flags =
      constants.O_CREAT |
      constants.O_EXCL |
      constants.O_RDWR |
      constants.O_NOFOLLOW |
      (process.platform === "linux" ? closeOnExec : 0);
    fd = openSync(join(dir, "result"), flags, 0o600);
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
export async function superviseProcess(
  executable: ResolvedProgram,
  args: string[],
  timeout = 2000,
  native = process.argv[0] === "scriptc",
  {
    input,
    rejectStderr = false,
    keepLockEnv = false,
    witnessed = true,
  }: { input?: Buffer; rejectStderr?: boolean; keepLockEnv?: boolean; witnessed?: boolean } = {},
): Promise<Buffer | undefined> {
  const deadline = performance.now() + timeout;
  // scriptc cannot release pipes on timeout or pass a file as stdin.
  // A stderr file cannot distinguish silence from a full tmpfs.
  if (
    timeout > 2147483647 ||
    !(timeout > 0) ||
    !Number.isFinite(deadline) ||
    (native && (rejectStderr || input !== undefined)) ||
    (input && input.length > limit) ||
    performance.now() >= deadline
  )
    return undefined;
  const witness = witnessed ? activeWitness() : undefined;
  let witnessLaunch: HelperWitnessLaunch | undefined;
  if (witness !== undefined) {
    const prepared = await witness.prepareHelper(witness.scope);
    if (prepared.action === "blocked") return undefined;
    if (prepared.action === "launch") {
      witnessLaunch = prepared.launch;
      if (performance.now() >= deadline) {
        await witness.finishHelper(witness.scope, witnessLaunch.file, false, undefined);
        return undefined;
      }
    }
  }
  return new Promise<Buffer | undefined>((resolve) => {
    let file: number | undefined;
    let observer: ReturnType<typeof launchObserver> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    let exited = false;
    let timedOut = false;
    let ended = native;
    let silent = !rejectStderr;
    let sent = input === undefined;
    let size = 0;
    const chunks: Buffer[] = [];
    const cleanup = protectTransports();
    function finish(success: boolean) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const child = observer?.child;
      const pid = child?.pid;
      child?.stdin?.destroy();
      child?.stdout?.destroy();
      child?.stderr?.destroy();
      if (!exited) child?.unref();
      let result: Buffer | undefined;
      try {
        if (!exited) observer?.stop();
        if (success && performance.now() < deadline)
          result = file === undefined ? Buffer.concat(chunks) : contents(file);
      } catch {
        result = undefined;
      }
      cleanup();
      try {
        if (file !== undefined) closeSync(file);
      } catch {
        result = undefined;
      }
      const value = performance.now() < deadline ? result : undefined;
      if (witness !== undefined && witnessLaunch !== undefined) {
        void witness
          .finishHelper(witness.scope, witnessLaunch.file, timedOut, pid)
          .catch(() => undefined)
          .then(() => resolve(value));
        return;
      }
      resolve(value);
    }
    function complete() {
      if (exited && ended && silent && sent) finish(true);
    }
    try {
      if (performance.now() >= deadline) return finish(false);
      if (native) file = resultFile();
      if (performance.now() >= deadline) return finish(false);
      observer = launchObserver(
        executable,
        args,
        file ?? "pipe",
        input !== undefined,
        rejectStderr,
        witnessLaunch === undefined ? undefined : { ...witnessLaunch, keepLockEnv },
      );
    } catch {
      finish(false);
      return;
    }
    const { child, stop } = observer;
    child.once("error", () => finish(false));
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      timedOut = true;
      return finish(false);
    }
    timer = setTimeout(() => {
      timedOut = true;
      finish(false);
    }, remaining);
    child.once("exit", (code) => {
      if (done) return;
      exited = true;
      // Release the group before waiting for pipe EOF to avoid PGID reuse.
      try {
        if (stop() || code !== 0) return finish(false);
      } catch {
        return finish(false);
      }
      complete();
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
        complete();
      });
      if (rejectStderr) {
        if (!child.stderr) return finish(false);
        child.stderr.once("error", () => finish(false));
        child.stderr.once("data", () => finish(false));
        child.stderr.once("end", () => {
          silent = true;
          complete();
        });
      }
      if (input) {
        if (!child.stdin) return finish(false);
        child.stdin.once("error", () => finish(false));
        child.stdin.once("finish", () => {
          sent = true;
          complete();
        });
        child.stdin.end(input);
      }
    }
  });
}

export interface Descriptors {
  list: () => string[];
  flags: (fd: number) => string;
  close: (fd: number) => void;
  target?: (fd: number) => string | undefined;
}
const procDescriptors: Descriptors = {
  list: () => readdirSync("/proc/self/fd"),
  flags: (fd) => readFileSync("/proc/self/fdinfo/" + fd, "latin1"),
  close: (fd) => {
    closeSync(fd);
  },
  target: (fd) => {
    try {
      return readlinkSync("/proc/self/fd/" + fd);
    } catch {
      return undefined;
    }
  },
};
// O_CLOEXEC in the octal flags of /proc/self/fdinfo.
const closeOnExec = 0o2000000;
// Both runtimes can pass through descriptors inherited by the parent.
// On Linux, close these above stderr before decoding the scan request.
// Leave the runtime's own close-on-exec descriptors and the active stall
// witness lock descriptor alone.
export function closeInherited(fds: Descriptors = procDescriptors, keepPath?: string): void {
  const keep = keepPath ?? process.env.SWARMREADY_WITNESS_LOCK;
  if (keepPath === undefined && process.env.SWARMREADY_WITNESS_LOCK !== undefined)
    delete process.env.SWARMREADY_WITNESS_LOCK;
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
    if (flags !== undefined && (Number.parseInt(flags, 8) & closeOnExec) === 0) {
      if (keep !== undefined && fds.target?.(fd) === keep) continue;
      fds.close(fd);
    }
  }
}
