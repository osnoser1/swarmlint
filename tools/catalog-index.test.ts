import assert from "node:assert/strict";
import { test } from "node:test";

import { renderCatalog } from "./catalog-index.ts";
import type { CatalogEntry } from "./schema.ts";

await test("catalog sorts entries, limits summaries, and describes application", () => {
  const entry = (id: string, kind: string, verdict = "adopt"): CatalogEntry => ({
    id,
    pathname: `rules/${id}.md`,
    kind,
    verdict,
    blocking: "true",
    appliesTo: "[node]",
    status: undefined,
    summary: "First sentence. Second sentence must not appear.",
  });
  const entries = [
    entry("ci/own-tool", "ci"),
    entry("x/z", "lint"),
    entry("x/a", "lint"),
    entry("x/local", "lint"),
    entry("x/discourage", "lint", "discourage"),
  ];
  const presets = [
    { id: "x/z", preset: { scopes: ["node"], fragment: { rule: "error" } } },
    { id: "x/a", preset: { scopes: ["typescript"], fragment: { rule: "error" } } },
  ] as Parameters<typeof renderCatalog>[1];
  const output = renderCatalog(entries, presets, "0.6.0");
  assert.ok(output.indexOf("[x/a]") < output.indexOf("[x/z]"));
  assert.match(output, /First sentence\./u);
  assert.doesNotMatch(output, /Second sentence/u);
  assert.match(output, /base and node-cli presets/u);
  assert.match(output, /node-cli preset/u);
  assert.match(output, /Local configuration; \[see entry\]/u);
  assert.match(
    output,
    /\[see entry\]\(https:\/\/github\.com\/swarm-ax\/swarmready\/blob\/v0\.6\.0\/rules\/ci\/own-tool\.md#configuration\)/u,
  );
  assert.match(
    output,
    /\[x\/a\]\(https:\/\/github\.com\/swarm-ax\/swarmready\/blob\/v0\.6\.0\/rules\/x\/a\.md\)/u,
  );
  assert.doesNotMatch(output, /\/blob\/main\//u);
  assert.doesNotMatch(output, /node tools\//u);
  const long = renderCatalog(
    [{ ...entry("x/long", "check"), summary: `${"word ".repeat(50)}End.` }],
    [],
    "0.6.0",
  );
  assert.ok(
    (long
      .split("\n")
      .find((line) => line.startsWith("| [x/long]"))
      ?.split(" | ")[4]?.length ?? 999) <= 160,
  );
});

await test("strict application reflects generated preset membership", () => {
  const entry: CatalogEntry = {
    id: "x/strict",
    pathname: "rules/x/strict.md",
    kind: "lint",
    verdict: "strict",
    blocking: "false",
    appliesTo: "[node]",
    status: undefined,
    summary: "Example.",
  };
  for (const scopes of [
    ["node"],
    ["javascript"],
    ["typescript", "project-specific"],
    ["typescript"],
    ["any"],
  ]) {
    const presets = (
      scopes.includes("project-specific")
        ? []
        : [{ id: entry.id, preset: { scopes, fragment: { rule: "error" } } }]
    ) as Parameters<typeof renderCatalog>[1];
    const result = renderCatalog([entry], presets, "0.6.0");
    if (
      (scopes.includes("typescript") && !scopes.includes("project-specific")) ||
      scopes.includes("any")
    )
      assert.match(result, /strict preset/u);
    else assert.match(result, /Local configuration; \[see entry\]/u);
  }
});
