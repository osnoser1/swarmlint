import assert from "node:assert/strict";
import { test } from "node:test";

import { readMarkdown } from "./markdown.ts";

void test("reads local inline, image and reference destinations outside code", () => {
  const document = readMarkdown(
    [
      "[guide](../guide.md#hello) ![logo](<logo with spaces.png>)",
      "[guide][read me]",
      "[Read Me]: ./readme.md",
      "~~~sh",
      "[ignored](missing.md)",
      "pnpm --filter tool run check",
      "~~~",
      "Use `[ignored](missing.md)` and `pnpm check`.",
      "<!-- [hidden](missing.md) -->",
      "[guide][undefined]",
    ].join("\n"),
  );
  assert.deepEqual(document.links, [
    { value: "./readme.md", line: 3 },
    { value: "../guide.md#hello", line: 1 },
    { value: "logo with spaces.png", line: 1 },
    { value: "[undefined]", line: 10 },
  ]);
  assert.deepEqual(
    document.commands.filter(({ value }) => value.startsWith("pnpm")),
    [
      { value: "pnpm --filter tool run check", line: 6 },
      { value: "pnpm check", line: 8 },
    ],
  );
});

void test("derives numbered heading anchors and recognizes explicit anchors", () => {
  const document = readMarkdown(
    '# A **plan**\n# A plan\n# A plan-1\nCafé Setup!\n---\n<a id="manual"></a>\n```\n# Hidden\n```\n',
  );
  assert.deepEqual(
    [...document.anchors],
    ["a-plan", "a-plan-1", "a-plan-1-1", "café-setup", "manual"],
  );
});

void test("ignores footnotes, index expressions and links in indented code", () => {
  const document = readMarkdown(
    [
      "[^1]: Footnote text",
      "Read [^1] or [^1][note].",
      "Index a[0][1], matrix[i][j], [0][1] and [i][j][k].",
      "",
      "    [sample](missing.md)",
      "    [sample]: missing.md",
      "    # Code",
      "    <span id=code>",
      "    pnpm check",
      "",
      "[guide][missing]",
    ].join("\n"),
  );
  assert.deepEqual(document.links, [{ value: "[missing]", line: 11 }]);
  assert.equal(document.anchors.size, 0);
  assert.deepEqual(
    document.commands.map(({ value }) => value.trim()),
    ["[sample](missing.md)", "[sample]: missing.md", "# Code", "<span id=code>", "pnpm check"],
  );
});

void test("uses rendered heading text and accepts IDs on arbitrary HTML elements", () => {
  const document = readMarkdown(
    [
      "# _foo_ bar",
      "# See [docs][d] now",
      "# See [docs] again",
      "# Caf&eacute; &amp; &#x3b8;",
      "> ## Quoted heading",
      "[d]: ./guide.md",
      "[docs]: ./guide.md",
      '<span data-id="wrong" id="span-anchor"></span>',
      "<div id = 'div-anchor'></div>",
      "<sup id=sup-anchor></sup>",
      '<a name="legacy"></a>',
    ].join("\n"),
  );
  for (const id of [
    "foo-bar",
    "see-docs-now",
    "see-docs-again",
    "café--θ",
    "quoted-heading",
    "span-anchor",
    "div-anchor",
    "sup-anchor",
    "legacy",
  ]) {
    assert.ok(document.anchors.has(id), id);
  }
  assert.equal(document.anchors.has("wrong"), false);
});

void test("strips HTML comments in prose while preserving comment markers in code", () => {
  const document = readMarkdown(
    [
      "Use `<!--` then [first](first.md).",
      "```sh",
      "<!--",
      "pnpm check",
      "```",
      "[second](second.md) <!-- [hidden](missing.md)",
      "pnpm hidden",
      "--> [third](third.md)",
      "```",
      "-->",
      "```",
    ].join("\n"),
  );
  assert.deepEqual(document.links, [
    { value: "first.md", line: 1 },
    { value: "second.md", line: 6 },
    { value: "third.md", line: 8 },
  ]);
  assert.deepEqual(
    document.commands.map(({ value }) => value),
    ["<!--", "pnpm check", "-->", "<!--"],
  );
});

void test("preserves multiline code spans with HTML comment markers", () => {
  const document = readMarkdown("Use `<!--\ncode` and [guide](guide.md).\n");
  assert.deepEqual(document.links, [{ value: "guide.md", line: 2 }]);
  assert.deepEqual(document.commands, [{ value: "<!-- code", line: 1 }]);
});
