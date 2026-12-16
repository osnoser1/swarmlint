import assert from "node:assert/strict";
import test from "node:test";

import { lintFiles } from "./rule-timing-files.ts";
import { fixture, repoFixture } from "./test-fixture.ts";

void test("falls back only after the OS rejects explicit paths and checks both walks", async (context) => {
  const { repo } = repoFixture(fixture(context), { "a.js": "", "b.js": "" });
  let toggledWalk = "a.js\nb.js\n";
  const invocations: string[][] = [];
  const inspect = (_cwd: string, args: string[]) => {
    const paths = args.slice(args.indexOf("--") + 1);
    invocations.push(paths);
    if (paths.length > 1) {
      return Promise.reject(Object.assign(new Error("spawn E2BIG"), { code: "E2BIG" }));
    }
    if (paths[0] === ".") {
      return Promise.resolve(args.includes("toggled") ? toggledWalk : "b.js\na.js\n");
    }
    return Promise.resolve(paths.map((file) => file.slice(2)).join("\n"));
  };

  assert.deepEqual(await lintFiles(repo, "control", "toggled", inspect), {
    files: ["a.js", "b.js"],
    paths: ["."],
  });
  assert.deepEqual(invocations, [["./a.js", "./b.js"], ["./a.js"], ["./b.js"], ["."], ["."]]);

  toggledWalk = "a.js\nsymlink.js\n";
  await assert.rejects(
    lintFiles(repo, "control", "toggled", inspect),
    /directory traversal adds "symlink\.js" and skips "b\.js"\. Point --dir at a smaller source directory/u,
  );
});
