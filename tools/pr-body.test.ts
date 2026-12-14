import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { checkPrBody } from "./pr-body.ts";

const template = await readFile(
  new URL("../.github/pull_request_template.md", import.meta.url),
  "utf8",
);

await test("the PR template requires answers rather than its prompts", () => {
  const errors = checkPrBody("draft.md", template);
  assert.equal(errors.length, 5);
  assert.ok(errors.every((error) => error.includes(".github/pull_request_template.md")));
  assert.deepEqual(
    checkPrBody("draft.md", template.replaceAll(/<!--.*?-->/gu, "n/a: fixture")),
    [],
  );
});

await test("commented and fenced headings cannot supply missing PR sections", () => {
  const source = [
    "<!--",
    "## Summary",
    "Commented summary",
    "-->",
    "```md",
    "## Verification",
    "Fenced verification",
    "```",
  ].join("\r\n");
  const errors = checkPrBody("draft.md", source);
  assert.equal(errors.length, 5);
});

await test("a fenced transcript can answer a section without consuming later headings", () => {
  const body = template
    .replace("<!-- What changed and why? -->", "```html\n<!-- raw output\n```")
    .replaceAll(/<!--.*?-->/gu, "n/a: fixture");
  assert.deepEqual(checkPrBody("draft.md", body), []);
});
