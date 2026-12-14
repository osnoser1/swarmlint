import assert from "node:assert/strict";
import { test } from "node:test";

import { readMarkdown } from "./markdown.ts";

void test("retains unique anchors and multiline spans in large repetitive documents", () => {
  const headings = readMarkdown("# same\n".repeat(20000));
  assert.equal(headings.anchors.size, 20000);
  assert.ok(headings.anchors.has("same-19999"));
  const spans = readMarkdown("`a\n".repeat(20000) + "[guide](guide.md)\n");
  assert.deepEqual(spans.links, [{ value: "guide.md", line: 20001 }]);
  const collision = readMarkdown("# x\n# x-1\n# x\n# x\n");
  assert.deepEqual([...collision.anchors], ["x", "x-1", "x-2", "x-3"]);
});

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
  assert.deepEqual(document.links, []);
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

void test("only diagnoses link-like undefined references in documents with definitions", () => {
  assert.deepEqual(
    readMarkdown("The cell [i][j] holds x; see [a][b] too. [guide][missing]").links,
    [],
  );
  assert.deepEqual(
    readMarkdown("[known]: known.md\n[i][j] [a][b] [1][x] [Read me][missing]").links,
    [
      { value: "known.md", line: 1 },
      { value: "[missing]", line: 2 },
    ],
  );
});

void test("reads continued reference destinations and ignores unbracketed destination spaces", () => {
  assert.deepEqual(
    readMarkdown('[guide]:\n    <guide file.md>\n[a](see below) [b](guide.md "Title")').links,
    [
      { value: "guide file.md", line: 1 },
      { value: "guide.md", line: 3 },
    ],
  );
});

void test("derives anchors from raw HTML headings and marks unknown entities as uncertain", () => {
  const document = readMarkdown(
    "<h2>Raw <em>HTML</em></h2>\n<h3>\nWrapped heading\n</h3>\n# &AElig; text",
  );
  assert.deepEqual([...document.anchors], ["raw-html", "wrapped-heading"]);
  assert.equal(document.uncertainAnchors, true);
});
