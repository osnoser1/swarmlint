import assert from "node:assert/strict";
import { test } from "node:test";

import { ToolError } from "../shared/output.ts";
import { parseOptions } from "../tools/worktree.ts";
import { disposableTree } from "./gates/ignored.ts";

const invalid = [
  "",
  "*",
  "**",
  "/",
  "dir/",
  "*dir",
  "d*r",
  "   ",
  "/cache/*",
  "a/../cache/*",
  "../cache",
  "cache/./*",
  "cache//*",
  "*/cache",
  "a/b*/c",
  "cache/\0",
  "cache/\n",
  "a\tb",
  "a\u007fb",
];
void test("WL-disposable-ignored rejects the whole policy at load time", () => {
  for (const value of invalid) {
    assert.throws(
      () => parseOptions(["--ignored-disposable", "cache/*", "--ignored-disposable", value]),
      (error) =>
        error instanceof ToolError &&
        error.code === "WORKTREE_CONFIG" &&
        error.message.includes(JSON.stringify(value)) &&
        error.nextAction.includes("cache/*"),
      JSON.stringify(value),
    );
  }
  const patterns = ["cache/*", "cache/*.tmp", "cache/out", "link"];
  assert.deepEqual(
    parseOptions(patterns.flatMap((p) => ["--ignored-disposable", p])).ignored?.disposable,
    patterns,
  );
});

void test("WL-disposable-ignored refuses invalid patterns even without the loader", () => {
  for (const value of invalid) {
    for (const disposable of [[value], ["cache/*", value]]) {
      assert.equal(disposableTree("cache/", { disposable }), false, JSON.stringify(disposable));
    }
  }
  assert.equal(disposableTree("cache/", { disposable: ["cache/*"] }), true);
});
