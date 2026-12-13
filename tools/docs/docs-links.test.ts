import assert from "node:assert/strict";
import { test } from "node:test";

import { linkFix, scriptFix } from "../lint-checks/docs-links.ts";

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
    assert.equal(linkFix("docs/index.md", value, files, anchors), undefined, value);
  }
  assert.match(
    linkFix("docs/index.md", "missing.md", files, anchors) ?? "",
    /existing repository path/u,
  );
  assert.match(linkFix("docs/index.md", "#changed", files, anchors) ?? "", /#café/u);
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
    scriptFix("pnpm run build", manifests, files, "packages/tool/docs/guide.md"),
    undefined,
  );
  assert.match(
    scriptFix("pnpm run check", manifests, files, "packages/tool/docs/guide.md") ?? "",
    /packages\/tool\/package\.json.*build/u,
  );
  assert.match(scriptFix("pnpm run deploy", manifests, files) ?? "", /package\.json.*check/u);
  assert.match(
    scriptFix("pnpm -F @test/missing run build", manifests, files) ?? "",
    /workspace package/u,
  );
  assert.match(scriptFix("node tools/missing.ts", manifests, files) ?? "", /existing tool path/u);
});
