import { ruleHarness } from "../test/rule-harness.ts";

const rule = ruleHarness("no-relative-package-imports", undefined, false, {
  "package.json": '{"name":"workspace","workspaces":["packages/*"]}',
  "packages/api/package.json": '{"name":"@example/api"}',
  "packages/api/src/fixture.ts": "export const fixture = true;",
  "packages/api/src/nested/package.json": '{"name":"@example/nested"}',
  "packages/unnamed/package.json": "{}",
  "src/cjs/package.json": '{"type":"commonjs"}',
  "src/cjs/legacy.cjs": "module.exports = true;",
  "local/fixture.ts": "export const fixture = true;",
});
const fix = "Use a public entry point of @example/api";

for (const source of [
  'import "./packages/api/src/fixture.ts";',
  'export * from "./packages/api/src/fixture.ts";',
  'export { fixture } from "./packages/api/src/fixture.ts";',
  'import fixture = require("./packages/api/src/fixture.ts");',
  'type Fixture = typeof import("./packages/api/src/fixture.ts");',
  'const path = "./packages/api"; import(path + "/src/fixture.ts");',
  'require("./packages/api/src/fixture.ts");',
  'require.resolve("./packages/api/src/fixture.ts");',
  'module.require("./packages/api/src/fixture.ts");',
  'vi.mock("./packages/api/src/fixture.ts");',
  'import { vi as v } from "vitest"; v.importActual("./packages/api/src/fixture.ts");',
  'import.meta.resolve("./packages/api/src/fixture.ts");',
  'import.meta.glob(["./local/*.ts", "./packages/api/src/*.ts"]);',
  'import.meta.glob("./packages/*/src/*.ts");',
  'import.meta.glob("./src/*.ts", { base: "./packages/api" });',
]) {
  rule.invalid(source, source, fix);
}

rule.invalid(
  "uses the nearest manifest even inside a package",
  'import "./packages/api/src/nested/generated.js";',
  "Use a public entry point of @example/nested",
);
rule.invalid(
  "nameless workspace member",
  'import "./packages/unnamed/fixture.js";',
  "Use the target package's public entry point",
);
rule.valid("module type marker", 'import legacy from "./src/cjs/legacy.cjs";');
rule.valid("public package export", 'import "@example/api/fixture";');
rule.valid("ordinary relative import", 'import "./local/fixture.ts";');
rule.valid("local glob", 'import.meta.glob("./local/*.ts");');
rule.valid(
  "shadowed lookalikes",
  `
  function check(require: Function, vi: {mock: Function}) {
    require("./packages/api/src/fixture.ts");
    vi.mock("./packages/api/src/fixture.ts");
  }
`,
);
