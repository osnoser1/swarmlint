import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import fc from "fast-check";

import { checkSchema, validateRule } from "./schema.ts";

const validRule = `---
id: typescript/no-console
kind: lint
verdict: adopt
applies-to: [typescript]
blocking: true
---

## Agent failure it prevents
Agents leave debug output.

## Configuration
Enable the rule.

\`\`\`json oxlint
{"rule":"error"}
\`\`\`

## Message contract
Use the project logger.

## Evidence
https://example.com/guide

## Cost
Measured 3 violations and 2 ms runtime.

## Exceptions
Allow temporary local debugging.
`;

async function tempDir(t: TestContext, prefix = "swarmready-check-") {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

await test("accepts a valid rule and path", () => {
  assert.deepEqual(validateRule(validRule, "rules/typescript/no-console.md").errors, []);
});

await test("accepts issue, pull request, and commit hash evidence references", () => {
  for (const reference of ["PR #12", "#12", "commit 1a2b3c4"]) {
    const rule = validRule.replace("https://example.com/guide", reference);
    assert.deepEqual(validateRule(rule, "rules/typescript/no-console.md").errors, [], reference);
  }
});

const badRules: [string, string, string, RegExp][] = [
  ["path format", validRule, "rules/TypeScript/no-console.md", /rule path must be/u],
  [
    "frontmatter delimiter",
    validRule.replace(/^---/u, "+++"),
    "rules/typescript/no-console.md",
    /missing opening frontmatter/u,
  ],
  [
    "flat entry format",
    validRule.replace("id: typescript/no-console", "  id: typescript/no-console"),
    "rules/typescript/no-console.md",
    /flat key: value/u,
  ],
  [
    "duplicate key",
    validRule.replace("blocking: true", "blocking: true\nblocking: false"),
    "rules/typescript/no-console.md",
    /duplicate frontmatter key/u,
  ],
  [
    "unknown key",
    validRule.replace("blocking: true", "blocking: true\nowner: team"),
    "rules/typescript/no-console.md",
    /unknown frontmatter key/u,
  ],
  [
    "missing kind",
    validRule.replace("kind: lint\n", ""),
    "rules/typescript/no-console.md",
    /missing required frontmatter key kind/u,
  ],
  [
    "invalid kind",
    validRule.replace("kind: lint", "kind: guideline"),
    "rules/typescript/no-console.md",
    /kind must be lint, check, ci, or template/u,
  ],
  [
    "empty kind",
    validRule.replace("kind: lint", "kind:"),
    "rules/typescript/no-console.md",
    /kind must be lint, check, ci, or template/u,
  ],
  [
    "required key",
    validRule.replace("blocking: true\n", ""),
    "rules/typescript/no-console.md",
    /missing required frontmatter key blocking/u,
  ],
  [
    "id/path match",
    validRule.replace("id: typescript/no-console", "id: typescript/no-debug"),
    "rules/typescript/no-console.md",
    /id must match path/u,
  ],
  [
    "verdict enum",
    validRule.replace("verdict: adopt", "verdict: allow"),
    "rules/typescript/no-console.md",
    /verdict must be/u,
  ],
  [
    "flow list",
    validRule.replace("applies-to: [typescript]", "applies-to: typescript"),
    "rules/typescript/no-console.md",
    /non-empty flow list/u,
  ],
  [
    "blocking enum",
    validRule.replace("blocking: true", "blocking: yes"),
    "rules/typescript/no-console.md",
    /blocking must be/u,
  ],
  [
    "status enum",
    validRule.replace("blocking: true", "blocking: true\nstatus: active"),
    "rules/typescript/no-console.md",
    /status only supports/u,
  ],
  [
    "unexpected section",
    validRule.replace("## Exceptions", "## Other\nStuff\n\n## Exceptions"),
    "rules/typescript/no-console.md",
    /unexpected level-two heading/u,
  ],
  [
    "missing section",
    validRule.replace("## Configuration\nEnable the rule.\n\n", ""),
    "rules/typescript/no-console.md",
    /section Configuration must appear exactly once/u,
  ],
  [
    "duplicate section",
    validRule.replace("## Configuration", "## Agent failure it prevents\nMore\n\n## Configuration"),
    "rules/typescript/no-console.md",
    /must appear exactly once/u,
  ],
  [
    "section order",
    validRule
      .replace(
        "## Configuration",
        "## Message contract\nUse the project logger.\n\n## Configuration",
      )
      .replace("## Message contract\nUse the project logger.\n\n## Evidence", "## Evidence"),
    "rules/typescript/no-console.md",
    /out of order/u,
  ],
  [
    "missing Oxlint settings",
    validRule.replace("json oxlint", "json"),
    "rules/typescript/no-console.md",
    /missing or invalid Oxlint preset configuration/u,
  ],
  [
    "invalid Oxlint settings",
    validRule.replace('"rule":"error"', '"rule":"off"'),
    "rules/typescript/no-console.md",
    /missing or invalid Oxlint preset configuration/u,
  ],
  [
    "empty evidence",
    validRule.replace("https://example.com/guide", ""),
    "rules/typescript/no-console.md",
    /Evidence section must be non-empty/u,
  ],
  [
    "evidence reference",
    validRule.replace("https://example.com/guide", "A study supports this."),
    "rules/typescript/no-console.md",
    /Evidence must contain a link/u,
  ],
  [
    "bare commit word",
    validRule.replace("https://example.com/guide", "The commit supports this."),
    "rules/typescript/no-console.md",
    /Evidence must contain a link/u,
  ],
  [
    "empty cost",
    validRule.replace("Measured 3 violations and 2 ms runtime.", ""),
    "rules/typescript/no-console.md",
    /Cost section must be non-empty/u,
  ],
];

for (const [name, content, pathname, diagnostic] of badRules) {
  await test(`reports schema error: ${name}`, () => {
    assert.match(validateRule(content, pathname).errors.join("\n"), diagnostic);
  });
}

await test("reports duplicate ids across rule files", async (t) => {
  const root = await tempDir(t);
  await mkdir(path.join(root, "rules/typescript"), { recursive: true });
  await writeFile(path.join(root, "rules/typescript/one.md"), validRule);
  await writeFile(path.join(root, "rules/typescript/two.md"), validRule);
  assert.match((await checkSchema(root)).join("\n"), /duplicate rule id typescript\/no-console/u);
});

await test("fenced headings do not count, and fenced Evidence and Cost content is non-empty", () => {
  const content = validRule
    .replace(
      "## Configuration\nEnable the rule.",
      "## Configuration\nEnable the rule.\n\n~~~md\n## Cost\n## Extra\n~~~",
    )
    .replace("https://example.com/guide", "```text\nhttps://example.com/guide\n## Exceptions\n```")
    .replace(
      "Measured 3 violations and 2 ms runtime.",
      "```text\nMeasured 3 violations and 2 ms runtime.\n```",
    );
  assert.deepEqual(validateRule(content, "rules/typescript/no-console.md").errors, []);
});

await test("schema scan ignores rules/_template.md", async (t) => {
  const root = await tempDir(t);
  await mkdir(path.join(root, "rules"), { recursive: true });
  await writeFile(path.join(root, "rules/_template.md"), "not a rule");
  assert.deepEqual(await checkSchema(root), []);
});

await test("schema scan fails when rules/ is missing", async (t) => {
  const root = await tempDir(t, "swarmready-no-rules-");
  await assert.rejects(checkSchema(root), /rules\/ directory is missing/u);
});

await test("valid frontmatter preserves the rule ID across line endings", () => {
  const slug = fc.stringMatching(/^[a-z]{1,16}(?:-[a-z]{1,8}){0,2}$/u);
  fc.assert(
    fc.property(slug, slug, fc.constantFrom("\n", "\r\n"), (namespace, name, newline) => {
      const id = `${namespace}/${name}`;
      const content = validRule.replace("typescript/no-console", id).replaceAll("\n", newline);
      const result = validateRule(content, `rules/${id}.md`);
      assert.deepEqual(result.errors, []);
      assert.equal(result.id, id);
    }),
    { seed: 20261213 },
  );
});
