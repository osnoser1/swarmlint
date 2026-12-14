import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { runCommand } from "../git.ts";
import { fixture, write } from "./test-fixture.ts";

void test("compiler lookup does not read a tsconfig above the measured worktree", (context) => {
  const dir = fixture(context);
  write(dir, "tsconfig.json", JSON.stringify({ files: ["outside.ts"] }));
  write(dir, "outside.ts", "export const value = 1;");
  const root = path.join(dir, "worktree");
  const cwd = path.join(root, "nested");
  mkdirSync(cwd, { recursive: true });
  const script = fileURLToPath(new URL("./compiler-diagnostics.ts", import.meta.url));
  const result = runCommand(process.execPath, [script, root], cwd);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /Cannot find tsconfig\.json.*--config/u);
});
