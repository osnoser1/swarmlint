import assert from "node:assert/strict";
import test from "node:test";

import { gap } from "./gap.ts";
import { fixture, repoFixture, write } from "./test-fixture.ts";

function rule(id: string, verdict: string, status = ""): string {
  return `---\nid: ${id}\nkind: lint\nverdict: ${verdict}\n${status}---\n`;
}

void test("compares consumers and candidate counts to a pinned catalog", (context) => {
  const dir = fixture(context);
  const { repo, commit } = repoFixture(dir, {
    "rules/eslint/adopted.md": rule("eslint/adopted", "adopt"),
    "rules/eslint/discouraged.md": rule("eslint/discouraged", "discourage"),
    "rules/tool/planned.md": rule("tool/planned", "adopt", "status: planned\n"),
    "rules/_template.md": "template",
  });
  write(repo, "rules/eslint/adopted.md", rule("eslint/adopted", "avoid"));
  const inventory = write(
    dir,
    "inventory.json",
    JSON.stringify({
      repositories: [{ repo: "consumer", enabledRules: ["eslint/discouraged", "another/unknown"] }],
    }),
  );
  const measure = write(
    dir,
    "measure.json",
    JSON.stringify({
      repo: "target",
      rules: [{ id: "eslint/candidate", count: 3, options: { max: 2 } }],
    }),
  );
  const markdown = gap(repo, [inventory, measure], commit);
  assert.ok(markdown.includes(commit));
  assert.match(markdown, /categories, defaults, or inherited presets require manual review/u);
  assert.match(markdown, /consumer and absent from the catalog\n\n- another\/unknown/u);
  assert.match(markdown, /absent from the consumer inventory\n\n- eslint\/adopted/u);
  assert.match(markdown, /\| eslint\/candidate \{"max":2\} \| 3 \| absent \|/u);
  assert.match(markdown, /Planned rules\n\n- tool\/planned/u);
  assert.doesNotMatch(markdown, /- eslint\/discouraged/u);
});

void test("explains how to regenerate unrecognized findings", (context) => {
  const dir = fixture(context);
  const { repo } = repoFixture(dir, { "rules/eslint/example.md": rule("eslint/example", "adopt") });
  const findings = write(dir, "findings.json", "{}");
  assert.throws(
    () => gap(repo, [findings]),
    /Pass JSON from pnpm research:inventory or pnpm research:measure/u,
  );
});
