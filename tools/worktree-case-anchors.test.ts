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
    `${pathname}:5: swarmready-check(worktree-case): duplicate anchor wl-example (first at line 1). Give the new case its own slug and update its links.`,
    `${pathname}:9: swarmready-check(worktree-case): expected '<a name="wl-missing"></a>' followed by a blank line above this heading.`,
    `${pathname}:11: swarmready-check(worktree-case): unknown anchor wl-missing. Link to a case with an explicit lowercase anchor, or add '<a name="wl-missing"></a>' and a blank line above '### WL-missing <title>'.`,
  ]);
});

await test("a case heading requires an anchor with the same slug", () => {
  const document = ['<a name="wl-old"></a>', "", "### WL-new Title"];
  assert.ok(
    checkWorktreeCaseAnchors(pathname, document.join("\n")).some((error) =>
      error.includes(
        `${pathname}:3: swarmready-check(worktree-case): expected '<a name="wl-new"></a>' followed by a blank line above this heading.`,
      ),
    ),
  );
});

await test("every ATX heading level can declare a worktree case", () => {
  for (const level of [1, 2, 3, 4, 5, 6]) {
    const heading = `${"#".repeat(level)} WL-example Title`;
    assert.deepEqual(checkWorktreeCaseAnchors(pathname, heading), [
      `${pathname}:1: swarmready-check(worktree-case): expected '<a name="wl-example"></a>' followed by a blank line above this heading.`,
    ]);
    assert.deepEqual(
      checkWorktreeCaseAnchors(pathname, `<a name="wl-example"></a>\n\n${heading}`),
      [],
    );
  }
});

await test("titled links, reference definitions, and prose IDs must resolve", () => {
  const document = [
    '<a name="wl-example"></a>',
    "",
    "### WL-example Title",
    '[ok](#wl-example "title") [bad](#wl-absent "title")',
    "[ok]: #wl-example",
    "[bad]: #wl-absent",
    "Compare `WL-example` with `WL-absent`.",
    "[other](different.md#wl-absent)",
  ];
  const errors = checkWorktreeCaseAnchors(pathname, document.join("\n"));
  assert.equal(errors.length, 3);
  assert.ok(
    errors.some((error) =>
      error.includes(":4: swarmready-check(worktree-case): unknown anchor wl-absent"),
    ),
  );
  assert.ok(
    errors.some((error) =>
      error.includes(":6: swarmready-check(worktree-case): unknown anchor wl-absent"),
    ),
  );
  assert.ok(
    errors.some((error) =>
      error.includes(":7: swarmready-check(worktree-case): unknown case WL-absent"),
    ),
  );
});

await test("orphan and fenced anchors cannot satisfy worktree case links", () => {
  const document = [
    '<a name="wl-orphan"></a>',
    "",
    "Some prose.",
    "",
    "~~~~markdown",
    '<a name="wl-fenced"></a>',
    "",
    "~~~",
    "### WL-fenced Title",
    "~~~~",
    "[orphan](#wl-orphan) [fenced](#wl-fenced)",
  ];
  assert.deepEqual(checkWorktreeCaseAnchors(pathname, document.join("\n")), [
    `${pathname}:1: swarmready-check(worktree-case): orphan anchor wl-orphan. Add a blank line followed by '### WL-orphan <title>' immediately below it.`,
    `${pathname}:11: swarmready-check(worktree-case): unknown anchor wl-orphan. Link to a case with an explicit lowercase anchor, or add '<a name="wl-orphan"></a>' and a blank line above '### WL-orphan <title>'.`,
    `${pathname}:11: swarmready-check(worktree-case): unknown anchor wl-fenced. Link to a case with an explicit lowercase anchor, or add '<a name="wl-fenced"></a>' and a blank line above '### WL-fenced <title>'.`,
  ]);
});

await test("a long sequence of incomplete destinations leaves the final link intact", () => {
  const document = `${"](#wl-a".repeat(16_000)}](#wl-missing)`;
  assert.match(
    checkWorktreeCaseAnchors(pathname, document).join("\n"),
    /^docs\/worktree-lifecycle-cases\.md:1: swarmready-check\(worktree-case\): unknown anchor wl-missing\.[^\n]+$/u,
  );
});
