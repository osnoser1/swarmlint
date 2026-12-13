import assert from "node:assert/strict";
import { test } from "node:test";

import { checkJavaScript } from "./lint-checks/js-allowlist.ts";

await test("requires a written reason for each JavaScript file", () => {
  const reasons = new Map([
    ["adapter.js", "Used by a runtime that requires JavaScript."],
    ["blank.mjs", " "],
  ]);
  const result = checkJavaScript(
    ["source.ts", "adapter.js", "blank.mjs", "script.cjs", "other.js"],
    reasons,
  );
  assert.deepEqual(
    result.map((message) => message.split(":")[0]),
    ["blank.mjs", "script.cjs", "other.js"],
  );
});
