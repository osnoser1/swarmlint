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
  assert.deepEqual(checkWorktreeCaseAnchors(pathname, document.join("\n")), [
    `${pathname}:3: swarmready-check(worktree-case): expected '<a name="wl-new"></a>' followed by a blank line above this heading.`,
  ]);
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
  const document = `${"](#wl-a".repeat(16_000)}[x](#wl-missing)`;
  assert.match(
    checkWorktreeCaseAnchors(pathname, document).join("\n"),
    /^docs\/worktree-lifecycle-cases\.md:1: swarmready-check\(worktree-case\): unknown anchor wl-missing\.[^\n]+$/u,
  );
});

await test("closed and unclosed fences cannot hide complete case blocks", () => {
  const block = '<a name="wl-foo"></a>\n\n### WL-foo Title\n';
  for (const close of ["~~~\n", ""]) {
    const errors = checkWorktreeCaseAnchors(pathname, block + "\n~~~markdown\n" + block + close);
    assert.equal(errors.length, 1);
    assert.match(errors[0] ?? "", /:5: swarmready-check\(worktree-case\): .*WL-foo.*line 6/u);
  }
});

await test("case block diagnostics cover CRLF and show the repair for invalid headings", () => {
  const anchor = '<a name="wl-foo"></a>';
  const caseBlock = [anchor, "", "### WL-foo Title", ""].join("\r\n");
  const duplicates = checkWorktreeCaseAnchors(pathname, caseBlock + caseBlock);
  assert.equal(duplicates.length, 1);
  assert.match(duplicates[0] ?? "", /:4: .*duplicate anchor wl-foo \(first at line 1\)/u);

  for (const [document, repair] of [
    ['<a name="wl-Foo"></a>\n\n### WL-Foo Title', /expected '### WL-foo Title'/u],
    [anchor + "\n### WL-foo Title", /followed by a blank line/u],
    [anchor + "\n\n### WL-foo", /expected '### WL-foo <title>'/u],
    [anchor + "\n\n### WL-foo ###", /expected '### WL-foo <title>'/u],
  ] as const) {
    const errors = checkWorktreeCaseAnchors(pathname, document);
    assert.equal(errors.length, 1, document);
    assert.match(errors[0] ?? "", repair);
  }
});

await test("links using case variants or generated heading IDs suggest the explicit anchor", () => {
  const document = [
    '<a name="wl-clean"></a>',
    "",
    "### WL-clean An example",
    "",
    '<a name="wl-clean-idle"></a>',
    "",
    "### WL-clean-idle Clean, idle, verified checkout",
    "",
    "[case](#WL-clean-idle)",
    "[generated](#wl-clean-idle-clean-idle-verified-checkout)",
  ].join("\n");
  const errors = checkWorktreeCaseAnchors(pathname, document);
  assert.equal(errors.length, 2);
  assert.ok(errors.every((error) => /use (?:the explicit anchor )?#wl-clean-idle\b/iu.test(error)));
});

await test("catalog prose ignores fragments of identifiers, issue keys, URLs, and code examples", () => {
  const document = [
    '<a name="wl-a"></a>',
    "",
    "### WL-a Title",
    "",
    "See WL-a- and WL-other_suffix. For WL-123 see https://example.com/issues/WL-unrelated.",
    "",
    "- An example",
    "",
    "    ~~~markdown",
    "    See WL-ignored and [example](#wl-ignored).",
    "    ~~~",
    "",
    "Write a sample link inside inline code: `[x](#wl-example)`",
    '<a href="#wl-html">HTML link</a>',
    "[angle](<#wl-angle>)",
    "See WL-missing.",
  ].join("\n");
  const errors = checkWorktreeCaseAnchors(pathname, document);
  assert.deepEqual(
    errors.map((error) => /:\d+: .*unknown (?:anchor|case) ([^. ]+)/u.exec(error)?.[1]),
    ["WL-missing", "wl-html", "wl-angle"],
  );
});

await test("large catalogs report link findings without exceeding the argument limit", () => {
  const document = "[x](#wl-missing)\n".repeat(150_000);
  const errors = checkWorktreeCaseAnchors(pathname, document);
  assert.equal(errors.length, 150_000);
  assert.equal(errors.at(-1)?.startsWith(pathname + ":150000: "), true);
});

await test("closed and unclosed HTML comments cannot hide a duplicate case block", () => {
  const block = '<a name="wl-foo"></a>\n\n### WL-foo Title\n';
  for (const [comment, anchorLine] of [
    ["<!-- Review note\n" + block + "-->\n", 6],
    ["<!-- Review note\n" + block, 6],
    ["<!-- Review note\n" + block.trimEnd() + " -->\n", 6],
    ["<!-- " + block + "-->\n", 5],
  ] as const) {
    const errors = checkWorktreeCaseAnchors(pathname, block + "\n" + comment);
    assert.deepEqual(errors, [
      `${pathname}:5: swarmready-check(worktree-case): this HTML comment contains case WL-foo at line ${anchorLine}. Move the case out of the comment or close it with '-->' before the anchor.`,
    ]);
  }
});

await test("a case after a closed code fence or HTML comment is visible", () => {
  const block = '<a name="wl-visible"></a>\n\n### WL-visible Title\n';
  for (const prefix of ["~~~text\nSample\n~~~\n\n", "<!-- Review note\n-->\n\n"]) {
    assert.deepEqual(checkWorktreeCaseAnchors(pathname, prefix + block), []);
  }
});

await test("comment markers in code do not hide subsequent cases", () => {
  const block = '<a name="wl-visible"></a>\n\n### WL-visible Title\n';
  const prefix = "~~~text\n<!--\n~~~\n\n" + "A command prints `<!--`.\n\n";
  assert.deepEqual(checkWorktreeCaseAnchors(pathname, prefix + block), []);
});

await test("a linked unknown ID is reported once and indented ATX case headings work", () => {
  const block = '<a name="wl-indent"></a>\n\n   ### WL-indent Title\n\n';
  const errors = checkWorktreeCaseAnchors(pathname, block + "See [WL-missing](#wl-missing).\n");
  assert.equal(errors.length, 1);
  assert.match(errors[0] ?? "", /:5: .*unknown anchor wl-missing/u);
});

await test("an anchor above a Setext case heading gets a single repair", () => {
  const errors = checkWorktreeCaseAnchors(pathname, '<a name="wl-foo"></a>\n\nWL-foo Title\n---\n');
  assert.equal(errors.length, 1);
  assert.match(errors[0] ?? "", /### WL-foo/u);
});
