import assert from "node:assert/strict";
import { test } from "node:test";

import { checkTrackedPaths } from "./privacy-paths.ts";

void test("scans tracked path segments and redacts matching private terms", () => {
  const term = "invented-private-token";
  const errors = checkTrackedPaths(
    [`assets/${term}.bin`, `assets/${["db", "local"].join(".")}`],
    [term],
  );
  assert.equal(errors.length, 2);
  assert.match(errors[0] ?? "", /private term/u);
  assert.doesNotMatch(errors.join("\n"), new RegExp(term, "u"));
  assert.match(errors[1] ?? "", /private hostname/u);
  assert.deepEqual(checkTrackedPaths(["assets/public.bin"], [term]), []);
});
