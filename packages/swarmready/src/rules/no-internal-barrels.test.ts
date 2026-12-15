import { ruleHarness } from "../test/rule-harness.ts";

const rule = ruleHarness("no-internal-barrels");
const fix = "Import directly from the owning module";

rule.invalid(
  "flags a single export-all",
  "export * from './leaf';",
  '"fixture.ts" re-exports "./leaf"',
);
rule.invalid("flags a named re-export", "export { item as renamed } from './leaf';", fix);
rule.invalid("flags namespace re-exports", "export * as helpers from './leaf';", fix);
rule.invalid("flags a type-only re-export", "export type { Item } from './leaf';", fix);
rule.invalid(
  "flags imported bindings re-exported later",
  "import leaf from './leaf';\r\nexport { leaf };",
  fix,
);
rule.valid(
  "allows a direct import and local implementation",
  "import leaf from './leaf';\nexport function item() { return leaf(); }",
);
rule.valid(
  "allows local declaration exports",
  "const item = 1; export { item }; export default item;",
);
rule.valid("allows a side effect import and empty export", "import './setup'; export {};");
rule.invalid(
  "flags a default export of an imported binding",
  "import { item } from './leaf'; export default item;",
  fix,
);

rule.invalid("flags an imported export assignment", "import * as a from './x'; export = a;", fix);
rule.invalid("flags an import-equals re-export", "import a = require('./x'); export { a };", fix);
rule.valid(
  "allows an export assignment to a local implementation",
  "const a = { value: 1 }; export = a;",
);

const reexport = "export * from './leaf';";
const exported = (exports: unknown, path: string) =>
  ruleHarness("no-internal-barrels", undefined, false, {
    path,
    files: { "package.json": JSON.stringify({ exports }) },
  });

exported("./src/index.ts", "src/index.ts").valid("exempts a string export", reexport);
exported(
  { ".": { import: { types: "./src/index.ts" }, default: "./dist/index.js" } },
  "src/index.ts",
).valid("exempts a nested conditional export", reexport);
exported({ "./feature": "./src/feature/index.ts" }, "src/feature/index.ts").valid(
  "exempts a subpath export",
  reexport,
);
exported({ "./*": "./src/*/index.ts" }, "src/feature/index.ts").invalid(
  "reports wildcard targets pending exact resolution",
  reexport,
  fix,
);
exported("./src/public/index.ts", "src/internal/index.ts").invalid(
  "reports an internal index in a package with exports",
  reexport,
  fix,
);
ruleHarness("no-internal-barrels", undefined, false, {
  path: "child/src/index.ts",
  files: {
    "package.json": JSON.stringify({ exports: "./child/src/index.ts" }),
    "child/package.json": JSON.stringify({ exports: "./src/other.ts" }),
  },
}).invalid("uses the nearest package manifest", reexport, fix);
ruleHarness("no-internal-barrels", undefined, false, {
  path: "src/index.ts",
  files: { "package.json": "{" },
}).invalid("reports when the nearest manifest is malformed", reexport, fix);
ruleHarness("no-internal-barrels", undefined, false, { path: "src/index.ts" }).invalid(
  "reports when no package manifest exists",
  reexport,
  fix,
);
