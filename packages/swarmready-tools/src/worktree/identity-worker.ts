import { workerProcess } from "./git.ts";

// Fixed CommonJS text that the supervised child runs with `node -e`. Only argv
// carries data: the absolute Git executable, the common directory, then each
// registered path, as lowercase hex of the original bytes. It reads metadata
// and gitfiles, and starts one process per found checkout: Git's own answer
// for the admin directory, from an environment with LC_ALL=C and no global or
// system configuration, without optional locks.
//
// Output protocol SR1. Each line ends in LF:
//   SR1 BEGIN i                 before entry i is touched
//   SR1 FOUND i T A D I         physical checkout T and admin A (hex), admin dev and ino;
//                               Git in T resolves the same admin
//   SR1 ABSENT i ROOT C -       lstat of the registered path failed with C
//   SR1 ABSENT i DOT C T        lstat of <path>/.git failed with C, and no
//                               .git or HEAD is in or above T or <path>
//   SR1 UNKNOWN i H             anything else; H is T or "-". Ends the batch.
//   SR1 END n                   n answers were written
// C is ENOENT or ENOTCONN. classify() is the only place that decides absence.
export const worker =
  workerProcess +
  String.raw`const fs = require("node:fs");
const big = { bigint: true };
const limit = 1048576n;
// Git answers within this budget, or the batch is unknown, before the
// supervisor's two-second deadline ends this process.
const deadline = process.hrtime.bigint() + 1500000000n;

function check(ok) {
  if (!ok) throw new Error("uncertain identity");
}
function bytes(value) {
  check(typeof value === "string" && /^(?:[0-9a-f]{2})+$/.test(value));
  return Buffer.from(value, "hex");
}
// A reported path must keep its exact bytes: valid UTF-8 without NUL.
function text(raw) {
  const value = raw.toString("utf8");
  check(raw.length > 0 && !raw.includes(0) && Buffer.from(value, "utf8").equals(raw));
  return value;
}
function hex(value) {
  return Buffer.from(value, "utf8").toString("hex");
}
function same(a, b) {
  check(a.dev === b.dev && a.ino === b.ino);
}
function unchanged(a, b) {
  same(a, b);
  check(a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs);
}
// Open only a regular file, without waiting on a FIFO swapped in after stat.
function read(path, before) {
  check(before.isFile() && before.size > 0n && before.size <= limit);
  const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  try {
    const opened = fs.fstatSync(fd, big);
    check(opened.isFile());
    unchanged(before, opened);
    const data = Buffer.alloc(Number(opened.size));
    for (let length = 0; length < data.length; ) {
      const count = fs.readSync(fd, data, length, data.length - length, null);
      check(count > 0);
      length += count;
    }
    check(fs.readSync(fd, Buffer.alloc(1), 0, 1, null) === 0);
    unchanged(opened, fs.fstatSync(fd, big));
    return data;
  } finally {
    fs.closeSync(fd);
  }
}
// Git trims final CR and LF from the whole file, then reads a C string.
function gitdir(data) {
  let end = data.length;
  while (end > 0 && (data[end - 1] === 10 || data[end - 1] === 13)) end--;
  const nul = data.indexOf(0);
  if (nul !== -1 && nul < end) end = nul;
  const prefix = Buffer.from("gitdir: ");
  check(end > prefix.length && data.subarray(0, prefix.length).equals(prefix));
  return text(data.subarray(prefix.length, end));
}
// Git looks above a checkout without .git for a .git entry, or for a
// directory with HEAD. Absence stands only when no such entry exists in the
// checkout or above it, on its physical or its registered path.
function missing(path) {
  try {
    fs.lstatSync(path, big);
  } catch (error) {
    return typeof error === "object" && error !== null && error.code === "ENOENT";
  }
  return false;
}
function unclaimed(paths) {
  for (const start of paths) {
    check(missing(start + "/HEAD"));
    for (let dir = start; dir !== "/"; ) {
      dir = dir.slice(0, dir.lastIndexOf("/")) || "/";
      const base = dir === "/" ? "" : dir;
      check(missing(base + "/.git") && missing(base + "/HEAD"));
    }
  }
}
// Git may reject the entry the pointer names, a .git directory with a broken
// HEAD or without commondir for example, and search above the checkout. Only
// the directory Git itself resolves, physical path and identity, counts.
function resolve(runGit, target) {
  const left = (deadline - process.hrtime.bigint()) / 1000000n;
  check(left > 0n);
  const result = runGit(["--no-optional-locks", "rev-parse", "--absolute-git-dir"], {
    cwd: target,
    env: { LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    timeout: Number(left),
    killSignal: "SIGKILL",
    maxBuffer: 65536,
    stdio: ["ignore", "pipe", "pipe"],
  });
  check(result.error === undefined && result.status === 0 && result.signal === null);
  check(result.stderr.length === 0);
  const output = result.stdout;
  check(output.length > 1 && output[output.length - 1] === 10);
  const reported = output.subarray(0, output.length - 1);
  check(text(reported)[0] === "/");
  return {
    path: text(fs.realpathSync.native(reported, { encoding: "buffer" })),
    stat: fs.statSync(reported, big),
  };
}
function classify(value, common, runGit) {
  let target;
  // The only proof of absence: lstat of the full registered path, or of that
  // path with /.git appended, fails with ENOENT or ENOTCONN. Every other
  // failure anywhere in classify is unknown.
  function lookup(path, site) {
    try {
      return { stat: fs.lstatSync(path, big) };
    } catch (error) {
      const code = typeof error === "object" && error !== null ? error.code : undefined;
      if (code !== "ENOENT" && code !== "ENOTCONN") throw error;
      return { answer: ["ABSENT", site, code, site === "DOT" ? hex(target) : "-"] };
    }
  }
  try {
    const raw = bytes(value);
    // Invalid bytes are unknown before any filesystem access, present or not.
    const registered = text(raw);
    check(registered[0] === "/");
    const root = lookup(raw, "ROOT");
    if (root.answer) return root.answer;
    const checkout = root.stat.isSymbolicLink() ? fs.statSync(raw, big) : root.stat;
    check(checkout.isDirectory());
    const physical = text(fs.realpathSync.native(raw, { encoding: "buffer" }));
    check(physical[0] === "/");
    same(checkout, fs.statSync(physical, big));
    target = physical;
    const dot = Buffer.concat([raw, Buffer.from("/.git")]);
    const pointer = lookup(dot, "DOT");
    same(checkout, fs.statSync(raw, big));
    if (pointer.answer) {
      unclaimed([target, registered]);
      return pointer.answer;
    }
    const kind = pointer.stat.isSymbolicLink() ? fs.statSync(dot, big) : pointer.stat;
    let source = dot;
    if (!kind.isDirectory()) {
      // Git resolves a relative gitdir from the physical checkout.
      const path = gitdir(read(dot, kind));
      source = path[0] === "/" ? path : target + "/" + path;
    }
    const resolved = fs.statSync(source, big);
    check(resolved.isDirectory());
    const admin = text(fs.realpathSync.native(source, { encoding: "buffer" }));
    same(resolved, fs.statSync(admin, big));
    const name = admin.slice(common.length + "/worktrees/".length);
    check(
      admin === common ||
        (admin.startsWith(common + "/worktrees/") && name !== "" && !name.includes("/")),
    );
    // An empty or foreign directory is not an admin. Never follow a special HEAD.
    const head = admin + "/HEAD";
    read(head, fs.lstatSync(head, big));
    const used = resolve(runGit, target);
    check(used.path === admin);
    same(resolved, used.stat);
    if (kind.isDirectory()) same(kind, fs.statSync(dot, big));
    else unchanged(kind, fs.statSync(dot, big));
    same(resolved, fs.statSync(source, big));
    same(checkout, fs.statSync(raw, big));
    return ["FOUND", hex(target), hex(admin), String(resolved.dev), String(resolved.ino)];
  } catch {
    return ["UNKNOWN", target === undefined ? "-" : hex(target)];
  }
}
function emit(...fields) {
  const line = Buffer.from(["SR1", ...fields].join(" ") + "\n", "latin1");
  for (let offset = 0; offset < line.length; ) {
    const count = fs.writeSync(1, line, offset, line.length - offset);
    check(count > 0);
    offset += count;
  }
}
const [git, root, ...paths] = process.argv.slice(1);
const program = text(bytes(git));
check(program[0] === "/");
const runGit = gitLauncher(program);
const common = text(bytes(root));
check(common[0] === "/");
let count = 0;
for (const value of paths) {
  emit("BEGIN", count);
  const answer = classify(value, common, runGit);
  emit(answer[0], count, ...answer.slice(1));
  count++;
  if (answer[0] === "UNKNOWN") break;
}
emit("END", count);
`;
