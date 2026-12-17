import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { linkFix, scriptFix } from "../lint-checks/docs-links.ts";

void test("loads workspace patterns only for supported script filters", () => {
  let reads = 0;
  const options = {
    get workspacePatterns() {
      reads += 1;
      return ["apps/*"];
    },
  };
  const manifests = new Map([
    ["package.json", { scripts: { check: "" } }],
    ["apps/example/package.json", { name: "example", scripts: { build: "" } }],
  ]);
  for (const command of ["pnpm check", "pnpm --filter example install", "pnpm -F '...' build"]) {
    assert.equal(scriptFix(command, manifests, new Set(), options), undefined);
  }
  assert.equal(reads, 0);
  assert.equal(scriptFix("pnpm -F example build", manifests, new Set(), options), undefined);
  assert.equal(reads, 1);
});

void test("documents unchecked command and HTML forms", () => {
  const rule = readFileSync(
    new URL("../../rules/process/doc-reference-integrity.md", import.meta.url),
    "utf8",
  );
  const exceptions = rule.split("## Exceptions")[1] ?? "";
  assert.match(exceptions, /Commands following another command/u);
  assert.match(exceptions, /pnpm options before the command/u);
  assert.match(exceptions, /raw HTML image targets/u);
  assert.match(rule, /local HTML `<a href>` targets/u);
});

void test("accepts placeholders, literal pnpm filters and available fallback binaries", () => {
  const manifests = new Map([
    ["fixtures/package.json", { name: "@x/y", scripts: { fixture: "" } }],
    ["packages/y/package.json", { name: "@x/y", scripts: { build: "" } }],
    ["package.json", { scripts: { check: "" } }],
  ]);
  const files = new Set(["node_modules/.bin/vitest"]);
  for (const command of [
    "pnpm run NAME",
    "pnpm run <name>",
    "pnpm --filter y build",
    "pnpm --filter ./packages/y/ build",
    "pnpm --filter . build",
    "pnpm --filter .. build",
    "pnpm vitest run",
  ]) {
    assert.equal(scriptFix(command, manifests, files), undefined, command);
  }
  assert.match(scriptFix("pnpm missing", manifests, files) ?? "", /pnpm exec <bin>/u);
});

void test("validates GitHub line anchors against the source line count", () => {
  const files = new Set(["guide.md"]);
  const anchors = () => new Set(["heading"]);
  const lines = () => 5;
  for (const link of ["guide.md#L5", "guide.md?plain=1#L3-L5"]) {
    assert.equal(linkFix("guide.md", link, files, { anchors, lines }), undefined, link);
  }
  assert.match(linkFix("guide.md", "guide.md#L6", files, { anchors, lines }) ?? "", /line/u);
});

void test("validates decoded local paths and fragments", () => {
  const files = new Set(["docs/index.md", "guide file.md", "docs"]);
  const anchors = () => new Set(["café"]);
  for (const value of [
    "../guide%20file.md?mode=1#caf%C3%A9",
    "#café",
    "#CAF%C3%89",
    "/docs/",
    "https://example.com/missing",
  ]) {
    assert.equal(linkFix("docs/index.md", value, files, { anchors }), undefined, value);
  }
  assert.match(
    linkFix("docs/index.md", "missing.md", files, { anchors }) ?? "",
    /existing repository path/u,
  );
  assert.match(linkFix("docs/index.md", "#changed", files, { anchors }) ?? "", /#café/u);
});

void test("checks explicit pnpm scripts and tool files while accepting pnpm commands and aliases", () => {
  const files = new Set(["tools/check.ts"]);
  const manifests = new Map([
    ["package.json", { scripts: { check: "" } }],
    ["packages/tool/package.json", { name: "@test/tool", scripts: { build: "" } }],
  ]);
  for (const command of [
    "pnpm deploy",
    "pnpm create",
    "pnpm env",
    "pnpm view",
    "pnpm version",
    "pnpm approve-builds",
    "pnpm licenses",
    "pnpm login",
    "pnpm prune",
    "pnpm root",
    "pnpm sbom",
    "pnpm self-update",
    "pnpm whoami",
    "pnpm dist-tags",
    "pnpm run check",
    "pnpm -F @test/tool run build",
    "pnpm --filter=./packages/tool run build",
    "node tools/check.ts",
    'pnpm --filter "@test/tool" run build',
    "pnpm --filter './packages/*' build",
    "pnpm --filter '...@test/tool' build",
    'pnpm -F "{packages/tool}" build',
    "pnpm -F './packages/[tool]' build",
    "pnpm -F '@test/too?' build",
    "pnpm -F '!@test/tool' build",
    "pnpm -F '@test/tool^' build",
    'pnpm -F "$PACKAGE" build',
  ]) {
    assert.equal(scriptFix(command, manifests, files), undefined, command);
  }
  assert.equal(
    scriptFix("pnpm run build", manifests, files, { document: "packages/tool/docs/guide.md" }),
    undefined,
  );
  assert.match(
    scriptFix("pnpm run check", manifests, files, { document: "packages/tool/docs/guide.md" }) ??
      "",
    /packages\/tool\/package\.json.*build/u,
  );
  assert.match(scriptFix("pnpm run deploy", manifests, files) ?? "", /package\.json.*check/u);
  assert.match(
    scriptFix("pnpm -F @test/missing run build", manifests, files) ?? "",
    /workspace package/u,
  );
  assert.match(scriptFix("node tools/missing.ts", manifests, files) ?? "", /existing tool path/u);
});
