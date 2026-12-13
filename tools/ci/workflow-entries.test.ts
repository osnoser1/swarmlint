import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { checkWorkflowEntries } from "./workflow-entries.ts";

await test("checks static workflow and composite action entries, ignoring quoted examples", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "workflow-entries-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, ".github/workflows"), { recursive: true });
  await mkdir(path.join(root, "packages/example/tools"), { recursive: true });
  await mkdir(path.join(root, ".github/actions/local"), { recursive: true });
  await writeFile(path.join(root, "package.json"), '{"scripts":{"check":"node check.ts"}}');
  await writeFile(
    path.join(root, "packages/example/package.json"),
    '{"name":"example","scripts":{"verify":"node tools/ok.ts"}}',
  );
  await writeFile(path.join(root, "packages/example/tools/ok.ts"), "");
  await writeFile(
    path.join(root, ".github/actions/local/action.yaml"),
    [
      "runs:",
      "  using: composite",
      "  steps:",
      "    - shell: bash",
      "      run: pnpm run missing-composite",
      "",
    ].join("\n"),
  );
  await writeFile(
    path.join(root, ".github/workflows/validate.yml"),
    [
      "jobs:",
      "  verify:",
      "    defaults:",
      "      run:",
      "        working-directory: packages/example",
      "    steps:",
      "      - run: node tools/ok.ts",
      "      - run: pnpm verify && pnpm run missing-package",
      "      - run: 'echo \"documentation; pnpm missing-example\"'",
      "      - run: pnpm --filter example run verify",
      "      - uses: ./.github/actions/local",
      "      - uses: ./.github/actions/missing",
      "      - run: node tools/missing.ts",
      "  reusable:",
      "    uses: ./.github/workflows/missing.yaml",
      "",
    ].join("\n"),
  );

  const errors = await checkWorkflowEntries(root);
  assert.deepEqual(
    errors.map((error) => error.split(". ")[0]),
    [
      '.github/actions/local/action.yaml:5: package script "missing-composite" is missing',
      '.github/workflows/validate.yml:8: package script "missing-package" is missing',
      '.github/workflows/validate.yml:12: local uses target "./.github/actions/missing" is missing',
      '.github/workflows/validate.yml:13: script "tools/missing.ts" is missing from "packages/example"',
      '.github/workflows/validate.yml:15: local uses target "./.github/workflows/missing.yaml" is missing',
    ],
  );
});
