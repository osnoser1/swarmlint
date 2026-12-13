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
