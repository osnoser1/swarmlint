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

const privateTerm = ["org", "private-repo"].join("/");
for (const [pathname, label] of [
  [["home", "alice", "notes.md"].join("/"), "absolute home path"],
  [["fixtures", "Users", "bob", "config.json"].join("/"), "absolute home path"],
  [`${privateTerm}/readme.md`, "private term"],
] as const) {
  void test(`redacts full-path ${label}: ${pathname}`, () => {
    const errors = checkTrackedPaths([pathname], [privateTerm]);
    assert.equal(errors.length, 1);
    assert.ok((errors[0] ?? "").includes(label));
    assert.doesNotMatch(errors.join("\n"), new RegExp(pathname, "u"));
    assert.doesNotMatch(errors.join("\n"), new RegExp(privateTerm, "u"));
  });
}
void test("accepts a clean nested path", () => {
  assert.deepEqual(checkTrackedPaths(["public/project/readme.md"], [privateTerm]), []);
});
