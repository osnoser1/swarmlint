import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { nativeEntries, scriptcProblems } from "./check-native.ts";

function temporary(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "check-native-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function write(path: string, content: string, mode = 0o644) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
  chmodSync(path, mode);
}

void test("entries come from compiled bins, exports and native probes", (t) => {
  const dir = temporary(t);
  write(
    join(dir, "package.json"),
    JSON.stringify({
      bin: { tool: "./dist/cli.js", "tool-a": "dist/aliases/a.js" },
      exports: {
        "./package.json": "./package.json",
        "./lib": { types: "./dist/lib/index.d.ts", default: "./dist/lib/index.js" },
        "./sub": "./dist/sub.mjs",
        "./legacy": "./lib/legacy.js",
        "./gone": "./dist/gone.js",
      },
    }),
  );
  for (const name of [
    "native-probe.ts",
    "native-lib-probe.ts",
    "native-smoke.ts",
    "src/cli.ts",
    "src/aliases/a.ts",
    "src/lib/index.ts",
    "src/sub.mts",
  ])
    write(join(dir, name), "");
  assert.deepEqual(nativeEntries(dir), {
    entries: [
      "native-lib-probe.ts",
      "native-probe.ts",
      "src/aliases/a.ts",
      "src/cli.ts",
      "src/lib/index.ts",
      "src/sub.mts",
    ],
    problems: [
      "package.json target ./lib/legacy.js has no source mapping. Point it at dist/<path>.js.",
      "package.json target ./dist/gone.js needs src/gone.ts. Add it or fix the target.",
    ],
  });
});

void test("a scriptc helper without the execute bit fails with the rebuild command", (t) => {
  const dir = temporary(t);
  const scriptc = join(dir, "node_modules", "scriptc");
  write(join(dir, "package.json"), "{}");
  write(join(scriptc, "package.json"), JSON.stringify({ name: "scriptc", version: "0.0.0" }));
  assert.deepEqual(scriptcProblems(dir).problems, [
    "scriptc is not installed. Run pnpm rebuild scriptc",
  ]);
  write(join(scriptc, "bin", "scriptc.exe"), "", 0o755);
  write(
    join(scriptc, "bin", "scriptc.exe.json"),
    JSON.stringify({ ts7: "../tsc", llvm_package: "../llvm" }),
  );
  write(join(scriptc, "tsc"), "");
  for (const tool of ["scriptc-llvm-codegen", "scriptc-comptime"])
    write(join(scriptc, "llvm", "bin", tool), "", 0o755);
  assert.deepEqual(scriptcProblems(dir).problems, [
    join(scriptc, "tsc") + " is not executable. Run pnpm rebuild scriptc",
  ]);
  chmodSync(join(scriptc, "tsc"), 0o755);
  assert.deepEqual(scriptcProblems(dir), {
    compiler: join(scriptc, "bin", "scriptc.exe"),
    problems: [],
  });
});
