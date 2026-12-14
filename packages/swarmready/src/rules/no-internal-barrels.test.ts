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
