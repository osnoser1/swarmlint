import assert from "node:assert/strict";
import { test } from "node:test";

import { closeInherited, superviseProcess } from "./supervise-process.ts";

void test("superviseProcess isolates the result file, arguments and environment", async () => {
  const source = `
    const fs = require("node:fs");
    for (const fd of [0, 2]) if (!fs.fstatSync(fd).isCharacterDevice()) process.exit(1);
    if (!fs.fstatSync(1).isFile()) process.exit(2);
    if (process.env.HOME || process.env.NODE_OPTIONS || process.cwd() !== "/") process.exit(3);
    process.stdout.write(process.argv[1]);
  `;
  const result = await superviseProcess(process.execPath, ["-e", source, "--", "--literal"]);
  assert.equal(result?.toString(), "--literal");
});
void test(
  "superviseProcess passes no descriptor beyond the result file",
  { skip: process.platform !== "linux" },
  async () => {
    const result = await superviseProcess("/bin/sh", ["-c", "ls /proc/$$/fd"]);
    assert.equal(result?.toString(), "0\n1\n2\n");
  },
);
void test("superviseProcess rejects failed launch and nonzero exit with output", async () => {
  assert.equal(await superviseProcess("/missing/node", []), undefined);
  assert.equal(
    await superviseProcess(process.execPath, ["-e", 'console.log("ok"); process.exitCode = 1']),
    undefined,
  );
});
void test(
  "superviseProcess discards partial output at the deadline",
  { timeout: 5000 },
  async () => {
    const source = 'console.log("partial"); setInterval(() => {}, 1000)';
    assert.equal(await superviseProcess(process.execPath, ["-e", source], 200), undefined);
  },
);
// A pipe would stay open until the descendant exits, after the deadline.
void test(
  "superviseProcess does not wait for descendants that keep the result file",
  { timeout: 5000 },
  async () => {
    const result = await superviseProcess("/bin/sh", ["-c", "echo done; sleep 5 &"], 1000);
    assert.equal(result?.toString(), "done\n");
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
