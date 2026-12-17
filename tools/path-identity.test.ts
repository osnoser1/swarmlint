import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { assertInside } from "./path-identity.ts";

void test("assertInside compares canonical identity, not path spelling", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "path-identity-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const real = join(dir, "real");
  const child = join(real, "a", "b");
  mkdirSync(child, { recursive: true });
  mkdirSync(join(dir, "realm"));
  symlinkSync(real, join(dir, "link"));
  for (const parent of [real, join(dir, "link"), join(dir, "link") + "/.", real + "/", dir])
    assertInside(child, parent);
  assertInside(join(dir, "link", "a", "b"), real);
  assertInside(join(dir, "link", "a", "b") + "/.", real + "/.");
  for (const [inner, parent] of [
    [child, child],
    [real, child],
    [join(dir, "realm"), real],
  ] as const)
    assert.throws(() => assertInside(inner, parent), /is not inside/u);
});
