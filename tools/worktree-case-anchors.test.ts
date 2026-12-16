import assert from "node:assert/strict";
import { test } from "node:test";

import { checkWorktreeCaseAnchors } from "./check.ts";

const pathname = "docs/worktree-lifecycle-cases.md";

await test("worktree case links survive a title change", () => {
  const document = [
    "[WL-example](#wl-example)",
    '<a name="wl-example"></a>',
    "",
    "### WL-example Renamed case",
  ];
  assert.deepEqual(checkWorktreeCaseAnchors(pathname, document.join("\n")), []);
});

await test("worktree case validation catches colliding IDs and broken links", () => {
  const document = [
    '<a name="wl-example"></a>',
    "",
    "### WL-example First case",
    "",
    '<a name="wl-example"></a>',
    "",
    "### WL-example Independently added case",
    "",
    "### WL-missing Missing anchor",
    "",
    "[WL-missing](#wl-missing)",
  ];
  assert.deepEqual(checkWorktreeCaseAnchors(pathname, document.join("\n")), [
    `${pathname}:5: swarmready-check(worktree-case): duplicate anchor wl-example. Give the new case its own slug and update its links.`,
    `${pathname}:9: swarmready-check(worktree-case): add a valid WL-<case-slug> ID and its matching lowercase anchor above the case heading.`,
    `${pathname}:11: swarmready-check(worktree-case): unknown anchor wl-missing. Link to the case's explicit lowercase anchor.`,
  ]);
});
