import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { renderCatalog, syncCatalogIndex } from "./catalog-index.ts";
import type { CatalogEntry } from "./schema.ts";

await test("catalog includes discouraged and adopted entries with usable links", () => {
  const entries: CatalogEntry[] = [
    {
      id: "ci/example",
      pathname: "rules/ci/example.md",
      kind: "ci",
      verdict: "adopt",
      blocking: "true",
      appliesTo: "[node]",
      status: undefined,
      summary: "First line\ncontinues | here.",
    },
    {
      id: "lint/example",
      pathname: "rules/lint/example.md",
      kind: "lint",
      verdict: "discourage",
      blocking: "false",
      appliesTo: "[any]",
      status: "planned",
      summary: "Avoid noise.",
    },
  ];
  const output = renderCatalog(entries);
  assert.match(output, /\[ci\/example\]\(\.\.\/rules\/ci\/example\.md\)/u);
  assert.match(
    output,
    /First line continues \\\| here\. \[Configuration\]\(\.\.\/rules\/ci\/example\.md#configuration\)/u,
  );
  assert.match(output, /discourage \(planned\)/u);
  assert.ok(output.indexOf("## lint") < output.indexOf("## ci"));
});

await test("stale and missing catalog requests the regenerate command", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "catalog-index-"));
  try {
    await mkdir(path.join(root, "docs"));
    assert.match((await syncCatalogIndex(root, [], false))[0] ?? "", /Run pnpm presets:generate/u);
    await syncCatalogIndex(root, [], true);
    assert.deepEqual(await syncCatalogIndex(root, [], false), []);
    const file = path.join(root, "docs/catalog.md");
    await writeFile(file, `${await readFile(file, "utf8")}stale`);
    assert.equal((await syncCatalogIndex(root, [], false)).length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
