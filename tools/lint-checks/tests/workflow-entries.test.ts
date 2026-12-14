import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { checkWorkflowEntries } from "../workflow-entries.ts";

await test("checks static workflow and composite action entries, ignoring quoted examples", async (t) => {
  const parent = await mkdtemp(path.join(tmpdir(), "workflow-entries-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const root = path.join(parent, "build", "checkout");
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

for (const [name, run] of Object.entries({
  recursive: "pnpm -r run missing",
  "recursive long flag": "pnpm --recursive run missing",
  directory: "pnpm --dir other run missing",
  "directory short flag": "pnpm -C other run missing",
  optional: "pnpm run --if-present missing",
  parallel: "pnpm --parallel run missing",
  stream: "pnpm --stream run missing",
  "repeated filters": "pnpm --filter example -F example run missing",
  "pnpm builtins":
    "pnpm i; pnpm up; pnpm rm; pnpm ls; pnpm why; pnpm rebuild; pnpm store path; pnpm env use; pnpm setup; pnpm config set; pnpm patch; pnpm deploy; pnpm import; pnpm link; pnpm init; pnpm create; pnpm approve-builds; pnpm dedupe; pnpm prune; pnpm bin; pnpm doctor; pnpm cache; pnpm licenses; pnpm self-update; pnpm x",
  "downloaded script":
    "bash <(curl -fsSL https://example.com/download-actionlint.bash)\n./actionlint",
  "extracted script": "tar xf a.tgz\nnode extracted/x.js",
  "created script": "touch tools/generated.js && node tools/generated.js",
  subshell: "pnpm missing; (cd other && pnpm run missing)",
  "brace group": "pnpm missing; { cd other && pnpm run missing; }",
  pushd: "pnpm missing; pushd other && pnpm run missing",
  "later cd": "pnpm missing; cd other && pnpm run missing",
  "directory change": "cd other && pnpm run missing",
  "generated dist": "node dist/missing.js",
  "generated build": "node src/../build/missing.js",
  "generated out": "./out/missing",
  "generated dependency": "node node_modules/example/missing.js",
  heredoc: "cat <<'EOF'\npnpm run missing\nEOF",
})) {
  await test(`skips ${name}`, async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), "workflow-entries-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    await mkdir(path.join(root, ".github/workflows"), { recursive: true });
    await writeFile(path.join(root, "package.json"), '{"name":"example","scripts":{}}');
    const steps = [
      run,
      "pnpm --silent run missing-real",
      "pnpm --filter=example run missing-filter",
      "pnpm -F example run missing-short",
    ];
    await writeFile(
      path.join(root, ".github/workflows/test.yml"),
      `jobs:\n  check:\n    steps:\n${steps.map((step) => `      - run: ${JSON.stringify(step)}\n`).join("")}`,
    );
    assert.deepEqual(
      (await checkWorkflowEntries(root)).map(
        (error) => error.match(/package script "([^"]+)"/u)?.[1],
      ),
      ["missing-real", "missing-filter", "missing-short"],
    );
  });
}

await test("accepts pnpm bin fallback while checking explicit scripts", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "workflow-bin-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, ".github/workflows"), { recursive: true });
  await mkdir(path.join(root, "node_modules/.bin"), { recursive: true });
  await writeFile(path.join(root, "node_modules/.bin/vitest"), "");
  await writeFile(path.join(root, "package.json"), '{"scripts":{}}');
  await writeFile(
    path.join(root, ".github/workflows/test.yml"),
    "jobs:\n  a:\n    steps:\n      - run: pnpm vitest run\n      - run: pnpm run vitest\n",
  );
  const errors = await checkWorkflowEntries(root);
  assert.equal(errors.length, 1);
  assert.match(errors[0] ?? "", /:5: package script "vitest"/u);
});

await test("resolves the nearest manifest and skips missing directories", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "workflow-cwd-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, ".github/workflows"), { recursive: true });
  await mkdir(path.join(root, "docs/nested"), { recursive: true });
  await writeFile(path.join(root, "package.json"), '{"scripts":{"build":"ok"}}');
  await writeFile(
    path.join(root, ".github/workflows/test.yml"),
    "jobs:\n  a:\n    steps:\n      - run: pnpm run build\n        working-directory: docs/nested\n      - run: pnpm run missing\n        working-directory: absent\n",
  );
  assert.deepEqual(await checkWorkflowEntries(root), []);
});

await test("skips ambiguous shell forms without ignoring unrelated missing files", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "workflow-shell-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, ".github/workflows"), { recursive: true });
  await writeFile(path.join(root, "package.json"), '{"scripts":{}}');
  const steps = [
    "bash /opt/missing.sh",
    'gh pr comment --body "hello\npnpm run quoted\n"',
    "pnpm run optional || true",
    "echo example && ./x",
  ];
  await writeFile(
    path.join(root, ".github/workflows/test.yml"),
    `jobs:\n  a:\n    steps:\n${steps.map((s) => `      - run: ${JSON.stringify(s)}\n`).join("")}`,
  );
  const errors = await checkWorkflowEntries(root);
  assert.equal(errors.length, 1);
  assert.match(errors[0] ?? "", /script "\.\/x" is missing/u);
});
