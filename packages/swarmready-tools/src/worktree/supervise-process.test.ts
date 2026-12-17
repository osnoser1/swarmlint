import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { test } from "node:test";

import { requireProgram, resolveProgram, runtimeProgram } from "./git-program.ts";
import { closeInherited, requireTmpfs, superviseProcess } from "./supervise-process.ts";

for (const native of [false, true])
  void test(
    "superviseProcess isolates " +
      (native ? "native file" : "pipe") +
      ", arguments and environment",
    { skip: native && process.platform !== "linux" },
    async () => {
      const source = `
      const fs = require("node:fs");
      const nullDevice = fs.statSync("/dev/null").rdev;
      for (const fd of [0, 2]) if (fs.fstatSync(fd).rdev !== nullDevice) process.exit(1);
      if (fs.fstatSync(1).isFile() !== ${String(native)}) process.exit(2);
      if (process.env.HOME || process.env.NODE_OPTIONS || process.cwd() !== "/") process.exit(3);
      process.stdout.write(process.argv[1]);
    `;
      const result = await superviseProcess(
        runtimeProgram(),
        ["-e", source, "--", "--literal"],
        2000,
        native ? true : undefined,
      );
      assert.equal(result?.toString(), "--literal");
    },
  );
void test(
  "process scan closes inherited descriptors above stderr at startup",
  { skip: process.platform !== "linux" },
  async () => {
    const source = `
      import { existsSync } from "node:fs";
      const { writeProcessScan } = await import(process.argv[1]);
      const inherited = ["142", "145"];
      const open = fd => existsSync("/proc/self/fd/" + fd);
      if (!inherited.every(open)) process.exit(1);
      try {
        writeProcessScan(["{"]);
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
      console.log(JSON.stringify(inherited.filter(open)));
    `;
    const result = await superviseProcess(requireProgram(await resolveProgram("/bin/bash")), [
      "-c",
      'exec 142>&1 145>&1; exec "$@"',
      "scan",
      process.execPath,
      "-e",
      source,
      new URL("./observation.ts", import.meta.url).href,
    ]);
    assert.equal(result?.toString(), "[]\n");
  },
);
void test("superviseProcess rejects failed launch and nonzero exit with output", async () => {
  assert.equal(await superviseProcess(runtimeProgram(), ["bad\0arg"]), undefined);
  assert.equal(
    await superviseProcess(runtimeProgram(), ["-e", 'console.log("ok"); process.exitCode = 1']),
    undefined,
  );
});
void test(
  "superviseProcess discards partial output at the deadline",
  { timeout: 5000 },
  async () => {
    const source = 'console.log("partial"); setInterval(() => {}, 1000)';
    assert.equal(await superviseProcess(runtimeProgram(), ["-e", source], 200), undefined);
  },
);
void test("closeInherited closes descriptors above stderr without close-on-exec", () => {
  const flags: Record<string, string> = {
    "0": "pos:\t0\nflags:\t02\n",
    "3": "pos:\t0\nflags:\t02000002\nmnt_id:\t15\n",
    "7": "pos:\t0\nflags:\t0100001\n",
    "9": "pos:\t0\nflags:\t0100000\n",
  };
  const closed: number[] = [];
  closeInherited({
    list: () => ["0", "1", "2", "3", "7", "9", "12"],
    flags: (fd) => flags[String(fd)] ?? assert.fail("EBADF " + String(fd)),
    close: (fd) => closed.push(fd),
  });
  assert.deepEqual(closed, [7, 9]);
});

void test("superviseProcess pins PATH for inspection tools", async () => {
  const result = await superviseProcess(runtimeProgram(), ["-p", "process.env.PATH"]);
  assert.equal(result?.toString().trim(), "/usr/bin:/bin");
});

for (const native of [false, true]) {
  void test(
    "superviseProcess bounds " + (native ? "native file" : "pipe") + " output",
    { skip: native && process.platform !== "linux" },
    async () => {
      const run = (size: number) =>
        superviseProcess(
          runtimeProgram(),
          ["-e", "process.stdout.write(Buffer.alloc(" + String(size) + "))"],
          5000,
          native,
        );
      const limit = 16 * 1024 * 1024;
      assert.equal((await run(limit))?.length, limit);
      assert.equal((await run(limit + 1))?.length, undefined);
    },
  );
}
void test(
  "native file is anonymous on tmpfs before launch",
  { skip: process.platform !== "linux" },
  async () => {
    const result = await superviseProcess(
      runtimeProgram(),
      [
        "-e",
        `
    const fs = require("node:fs");
    const info = fs.fstatSync(1);
    if (info.nlink !== 0 || !info.isFile() || fs.statfsSync("/proc/self/fd/1").type !== 0x01021994) process.exit(1);
    console.log("ok");
  `,
      ],
      2000,
      true,
    );
    assert.equal(result?.toString(), "ok\n");
  },
);

const shm = "42 1 0:9 / /dev/shm rw - tmpfs shm rw\n";
void test("native file requires one tmpfs mount at /dev/shm", () => {
  requireTmpfs(shm);
  for (const table of [
    "",
    shm.replace("/dev/shm", "/dev/shm-other"),
    shm + shm.replace("42 ", "43 "),
    shm.replace("tmpfs shm", "fuse tmpfs"),
    shm.replace("tmpfs", "ext4"),
  ])
    assert.throws(() => requireTmpfs(table), /Missing tmpfs/u, table);
});

void test("native launch checks mountinfo before creating a result directory", async (t) => {
  const read = t.mock.method(fs, "readFileSync", () => shm.replace("tmpfs", "ext4"));
  const create = t.mock.method(fs, "mkdtempSync", () => {
    throw new Error("unexpected result directory");
  });
  syncBuiltinESMExports();
  try {
    assert.equal(await superviseProcess(runtimeProgram(), [], 2000, true), undefined);
    assert.equal(read.mock.calls[0]?.arguments[0], "/proc/self/mountinfo");
    assert.equal(create.mock.callCount(), 0);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});
