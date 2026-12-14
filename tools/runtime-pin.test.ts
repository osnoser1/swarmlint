import assert from "node:assert/strict";
import { test } from "node:test";

import { checkRuntimePin } from "./lint-checks/runtime-pin.ts";

const version = "26.15.0";
const runtime = { name: "node", version, onFail: "download" };
const engines = { node: `>=${version} <27` };
const input = {
  nvmrc: version,
  packageJson: JSON.stringify({ devEngines: { runtime }, engines }),
  workspace: `allowBuilds:\n  node@runtime:${version}: true\n`,
  activeNode: version,
};

void test("accepts the exact pin and supported workspace formatting", () => {
  for (const workspace of [
    input.workspace,
    input.workspace.replaceAll("\n", "\r\n"),
    `allowBuilds:\n  "node@runtime:${version}": true\n`,
    `allowBuilds: # builds\n  node@runtime:${version}: true # pinned runtime\n`,
    input.workspace.trimEnd(),
  ]) {
    assert.deepEqual(checkRuntimePin({ ...input, workspace }), []);
  }
});

void test("derives the engine range from the major in .nvmrc", () => {
  const nextVersion = "27.0.1";
  assert.deepEqual(
    checkRuntimePin({
      nvmrc: nextVersion,
      packageJson: JSON.stringify({
        devEngines: { runtime: { ...runtime, version: nextVersion } },
        engines: { node: `>=${nextVersion} <28` },
      }),
      workspace: input.workspace.replace(version, nextVersion),
      activeNode: nextVersion,
    }),
    [],
  );
  const errors = checkRuntimePin({ ...input, nvmrc: nextVersion });
  assert.equal(errors.length, 4);
  assert.match(errors.join("\n"), /Set engines\.node to ">=27\.0\.1 <28"/u);
});

for (const nvmrc of [`v${version}`, "lts/*"]) {
  void test(`rejects .nvmrc value ${nvmrc}`, () => {
    const errors = checkRuntimePin({ ...input, nvmrc });
    assert.equal(errors.length, 1);
    assert.match(errors.join("\n"), /^\.nvmrc:1: .*exact Node version/u);
  });
}

for (const [name, configuredRuntime] of [
  ["name", { ...runtime, name: "bun" }],
  ["version", { ...runtime, version: "26.14.0" }],
  ["onFail", { ...runtime, onFail: "error" }],
  ["array", [runtime]],
] as const) {
  void test(`rejects a devEngines.runtime ${name} mismatch`, () => {
    const packageJson = JSON.stringify({ devEngines: { runtime: configuredRuntime }, engines });
    const errors = checkRuntimePin({ ...input, packageJson });
    assert.equal(errors.length, 1);
    assert.match(errors.join("\n"), /^package\.json:1: .*Set devEngines\.runtime/u);
  });
}

for (const [name, configuredEngines] of [
  ["loose", { node: `>=${version}` }],
  ["missing", {}],
] as const) {
  void test(`rejects a ${name} engines.node range`, () => {
    const packageJson = JSON.stringify({ devEngines: { runtime }, engines: configuredEngines });
    const errors = checkRuntimePin({ ...input, packageJson });
    assert.equal(errors.length, 1);
    assert.match(errors.join("\n"), /^package\.json:1: .*Set engines\.node/u);
  });
}

for (const [name, workspace] of [
  ["extra", `${input.workspace}  node@runtime:26.14.0: true\n`],
  ["false", input.workspace.replace("true", "false")],
  ["missing", "allowBuilds:\n  other: true\n"],
] as const) {
  void test(`rejects Node runtime approval when ${name}`, () => {
    const errors = checkRuntimePin({ ...input, workspace });
    assert.equal(errors.length, 1);
    assert.match(
      errors.join("\n"),
      /^pnpm-workspace\.yaml:1: .*Keep exactly one Node runtime entry/u,
    );
  });
}

void test("recommends pnpm lint first when the active Node differs", () => {
  const errors = checkRuntimePin({ ...input, activeNode: "26.14.0" });
  assert.equal(errors.length, 1);
  assert.match(errors.join("\n"), /Run pnpm lint.*Alternatively, run nvm install/u);
});
