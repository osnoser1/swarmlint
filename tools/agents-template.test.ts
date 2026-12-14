import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

await test("the consumer instructions template stays short and has fillable placeholders", async () => {
  const template = await readFile(
    new URL("../templates/AGENTS.template.md", import.meta.url),
    "utf8",
  );
  assert.ok(template.trimEnd().split("\n").length <= 60);
  let filled = template;
  for (const placeholder of [
    "<check command>",
    "<lint config path>",
    "<task category>",
    "<link to the owning document section>",
  ]) {
    assert.ok(filled.includes(placeholder), `Missing ${placeholder}`);
    filled = filled.replaceAll(placeholder, "example");
  }
  assert.ok(!filled.includes("<") && !filled.includes(">"), "Use the documented placeholder form");
});
