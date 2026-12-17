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
import { tmpdir } from "node:os";
import { join } from "node:path";

import { launchObserver } from "./git.ts";

const limit = 16 * 1024 * 1024;

// The child writes its result to a private file that is unlinked before it
// starts. No pipe ties the caller to the child: a filesystem request can block
// the child after SIGKILL, and a pipe stays readable until every holder exits.
function resultFile(): number {
  const dir = mkdtempSync(join(tmpdir(), "swarmready-"));
  try {
    return openSync(join(dir, "result"), "wx+", 0o600);
  } finally {
    rmSync(dir, { recursive: true, force: true });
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

// Run one inspection pass in a child from / with LC_ALL=C only. stdin and
// stderr are /dev/null; stdout is the result file. Resolve with the output
// after a zero exit before the deadline, else undefined, which callers treat
// as an incomplete observation. At the deadline, send SIGKILL and resolve
// without waiting for the exit. Descendants are never waited for.
export function superviseProcess(
  executable: string,
  args: string[],
  timeout = 2000,
): Promise<Buffer | undefined> {
  const deadline = performance.now() + timeout;
  let output: number;
  try {
    output = resultFile();
  } catch {
    return Promise.resolve(undefined);
  }
  return new Promise<Buffer | undefined>((resolve) => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function finish(read: boolean) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      let result: Buffer | undefined;
      try {
        result = read ? contents(output) : undefined;
      } catch {
        result = undefined;
      }
      try {
        closeSync(output);
      } catch {
        // The result is already decided.
      }
      resolve(result);
    }
    let child: ReturnType<typeof launchObserver>;
    try {
      child = launchObserver(executable, args, output);
    } catch {
      finish(false);
      return;
    }
    timer = setTimeout(
      () => {
        child.unref();
        try {
          child.kill("SIGKILL");
        } catch {
          // Report an incomplete observation even if signalling fails.
        }
        finish(false);
      },
      Math.max(0, deadline - performance.now()),
    );
    child.once("error", () => {
      child.unref();
      finish(false);
    });
    child.once("exit", (code) => finish(code === 0 && performance.now() < deadline));
  });
}

interface Descriptors {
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
