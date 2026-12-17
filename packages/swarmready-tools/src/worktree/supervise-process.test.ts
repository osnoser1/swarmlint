import assert from "node:assert/strict";
import { test } from "node:test";

import { runtimeProgram, shellProgram } from "./git-program.ts";
import { closeInherited, superviseProcess } from "./supervise-process.ts";

void test("superviseProcess isolates the pipe, arguments and environment", async () => {
  const source = `
    const fs = require("node:fs");
    for (const fd of [0, 2]) if (!fs.fstatSync(fd).isCharacterDevice()) process.exit(1);
    if (fs.fstatSync(1).isFile()) process.exit(2);
    if (process.env.HOME || process.env.NODE_OPTIONS || process.cwd() !== "/") process.exit(3);
    process.stdout.write(process.argv[1]);
  `;
  const result = await superviseProcess(runtimeProgram(), ["-e", source, "--", "--literal"]);
  assert.equal(result?.toString(), "--literal");
});
void test(
  "superviseProcess passes no descriptor beyond stdout",
  { skip: process.platform !== "linux" },
  async () => {
    const result = await superviseProcess(shellProgram(), ["-c", "ls /proc/$$/fd"]);
    assert.equal(result?.toString(), "0\n1\n2\n");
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
