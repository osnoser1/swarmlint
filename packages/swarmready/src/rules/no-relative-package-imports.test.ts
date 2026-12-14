import { deepStrictEqual } from "node:assert";
import { test } from "node:test";

import { ruleHarness } from "../test/rule-harness.ts";
import { pnpmPackages } from "./no-relative-package-imports.ts";

const rule = ruleHarness("no-relative-package-imports", undefined, false, {
  files: {
    "package.json": '{"name":"workspace","workspaces":["packages/*"]}',
    "packages/api/package.json": '{"name":"@example/api"}',
    "packages/api/src/fixture.ts": "export const fixture = true;",
    "packages/api/src/nested/package.json": '{"name":"@example/nested"}',
    "packages/unnamed/package.json": "{}",
    "src/cjs/package.json": '{"type":"commonjs"}',
    "src/cjs/legacy.cjs": "module.exports = true;",
    "local/fixture.ts": "export const fixture = true;",
  },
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
rule.invalid(
  "glob cannot climb above the repository",
  'import.meta.glob("../../../../../../../../../../**/*.ts");',
  "Keep the glob",
);
ruleHarness("no-relative-package-imports", undefined, false, {
  files: {
    "package.json": '{"name":"app"}',
    "node_modules/dep/package.json": '{"name":"dep"}',
    "node_modules/dep/index.ts": "export const value = 1;",
  },
  path: "src/fixture.ts",
}).valid("glob ignores dependencies", 'import.meta.glob("../**/*.ts");');
rule.valid(
  "shadowed lookalikes",
  `
  function check(require: Function, vi: {mock: Function}) {
    require("./packages/api/src/fixture.ts");
    vi.mock("./packages/api/src/fixture.ts");
  }
`,
);

for (const rootManifest of ['{"private":true,"workspaces":["packages/*"]}', '{"private":true}']) {
  const files = {
    "package.json": rootManifest,
    "packages/api/package.json": '{"name":"@example/api"}',
    "packages/web/package.json": '{"name":"@example/web"}',
    "src/cjs/package.json": '{"type":"commonjs"}',
  };
  ruleHarness("no-relative-package-imports", undefined, false, {
    files,
    path: "tools/t.ts",
  }).invalid(
    `tools in a nameless root reach into a package (${rootManifest})`,
    'import "../packages/api/src/a.ts";',
    fix,
  );
  ruleHarness("no-relative-package-imports", undefined, false, {
    files,
    path: "packages/web/src/w.ts",
  }).invalid(
    `package reaches into a nameless root (${rootManifest})`,
    'import "../../../tools/x.ts";',
    "Use the target package's public entry point",
  );
  ruleHarness("no-relative-package-imports", undefined, false, { files }).valid(
    `nested module marker inherits a nameless root (${rootManifest})`,
    'import "./src/cjs/legacy.cjs";',
  );
}

const pnpm = ruleHarness("no-relative-package-imports", undefined, false, {
  files: {
    "package.json": '{"private":true}',
    "pnpm-workspace.yaml":
      "packages: # Workspace members\n  - packages/*\n  - '!packages/excluded' # Local files\n",
    "packages/member/package.json": "{}",
    "packages/excluded/package.json": "{}",
  },
});
pnpm.invalid(
  "nameless pnpm workspace member",
  'import "./packages/member/src/a.ts";',
  "Use the target package's public entry point",
);
pnpm.valid("excluded pnpm workspace member", 'import "./packages/excluded/src/a.ts";');

for (const source of ["package.json", "pnpm-workspace.yaml"] as const) {
  for (const pattern of ["./packages/*", "././packages/*", "packages/*/"]) {
    const files = {
      "package.json": JSON.stringify({
        private: true,
        ...(source === "package.json" ? { workspaces: [pattern, "!./packages/ignored/"] } : {}),
      }),
      ...(source === "pnpm-workspace.yaml"
        ? { "pnpm-workspace.yaml": `packages:\n  - '${pattern}'\n  - '!./packages/ignored/'\n` }
        : {}),
      "packages/member/package.json": "{}",
      "packages/ignored/package.json": "{}",
    };
    const workspace = ruleHarness("no-relative-package-imports", undefined, false, { files });
    workspace.invalid(
      `${source}: ${pattern}`,
      'import "./packages/member/src/a.ts";',
      "Use the target package's public entry point",
    );
    workspace.valid(
      `${source}: normalized exclusion with ${pattern}`,
      'import "./packages/ignored/src/a.ts";',
    );
  }
}

const pnpmHash = ruleHarness("no-relative-package-imports", undefined, false, {
  files: {
    "package.json": '{"private":true}',
    "pnpm-workspace.yaml": `packages:
  - packages/*#x
  - packages/* # comment
  - '!packages/ignored'
  - 'quoted/*#x'
  - "double/*#x"
`,
    "packages/member#x/package.json": "{}",
    "packages/member#x/src/a.ts": "export {};",
    "packages/member/package.json": "{}",
    "packages/ignored/package.json": "{}",
    "quoted/member#x/package.json": "{}",
    "quoted/member#x/src/a.ts": "export {};",
    "double/member#x/package.json": "{}",
    "double/member#x/src/a.ts": "export {};",
  },
});
pnpmHash.invalid(
  "unquoted hash in workspace scalar",
  'import.meta.glob("./packages/*#x/src/*.ts");',
  "Use the target package's public entry point",
);
pnpmHash.invalid(
  "pattern after unquoted hash and inline comment",
  'import "./packages/member/src/a.ts";',
  "Use the target package's public entry point",
);
pnpmHash.valid("exclusion after unquoted hash", 'import "./packages/ignored/src/a.ts";');
pnpmHash.invalid(
  "single quoted hash",
  'import.meta.glob("./quoted/*#x/src/*.ts");',
  "Use the target package's public entry point",
);
pnpmHash.invalid(
  "double quoted hash",
  'import.meta.glob("./double/*#x/src/*.ts");',
  "Use the target package's public entry point",
);

const pnpmUnsupported = ruleHarness("no-relative-package-imports", undefined, false, {
  files: {
    "package.json": '{"private":true}',
    "pnpm-workspace.yaml": `packages:
  - packages/*
  - [unsupported]
  - '!packages/ignored'
other:
  - other/*
`,
    "packages/member/package.json": "{}",
    "packages/ignored/package.json": "{}",
    "other/after/package.json": "{}",
  },
});
pnpmUnsupported.invalid(
  "included before unsupported item",
  'import "./packages/member/src/a.ts";',
  "Use the target package's public entry point",
);
pnpmUnsupported.valid("next section is not read", 'import "./other/after/src/a.ts";');
pnpmUnsupported.valid("exclusion after unsupported item", 'import "./packages/ignored/src/a.ts";');

ruleHarness("no-relative-package-imports", undefined, false, {
  files: {
    "package.json": '{"name":"outer"}',
    "repo/.git": "gitdir: elsewhere",
    "repo/package.json": '{"private":true}',
  },
}).invalid(
  "a nameless repository manifest is a boundary inside an outer package",
  'import "./repo/tools/x.ts";',
  "Use the target package's public entry point",
);

await test("pnpm workspace comments and hash characters", () => {
  deepStrictEqual(pnpmPackages("packages:\n  - # just a comment\n  - packages/*\n"), [
    "packages/*",
  ]);
  deepStrictEqual(pnpmPackages("packages:\n  - '#quoted'\n  - packages/*#x\n"), [
    "#quoted",
    "packages/*#x",
  ]);
});
