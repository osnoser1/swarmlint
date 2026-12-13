import { test } from "node:test";

import { ruleHarness } from "../test/rule-harness.ts";

const rule = ruleHarness("no-policy-suppression");

void test("rejects protected rules with either prefix in all directive forms", () => {
  for (const prefix of ["eslint", "oxlint"]) {
    const name = "eslint/max-lines";
    const directive = `${prefix}-disable`;
    const fixtures = [
      `/* ${directive} ${name} -- generated file */\nexport {};`,
      `// ${directive} ${name}\nexport {};`,
      `export {}; // ${directive}-line ${name}`,
      `/* ${directive}-line ${name} */ export {};`,
      `// ${directive}-next-line ${name}\nexport {};`,
      `/* ${directive}-next-line ${name} */\nexport {};`,
    ];
    for (const fixture of fixtures) {
      rule.expectInvalid(fixture, "For eslint/max-lines, split the file by responsibility.");
    }
  }
});

rule.invalid(
  "recognizes an unqualified rule in a mixed list",
  "/* oxlint-disable no-debugger, max-lines -- generated file */",
  "eslint/max-lines",
);
rule.invalid(
  "recognizes a native policy disable with an unspaced justification separator",
  "/* oxlint-disable eslint/max-lines--generated file */",
  "eslint/max-lines",
);
rule.invalid(
  "blocks a native blanket with an unspaced justification separator",
  "/* oxlint-disable --generated file */",
  "Replace the blanket disable",
);
rule.invalid(
  "protects boundary rules",
  "/* eslint-disable import/no-relative-parent-imports */",
  "use the public package entrypoint",
);
rule.invalid(
  "protects test timing rules",
  "/* oxlint-disable swarmready/no-real-time-sleeps */",
  "use an explicitly advanced test clock",
);
rule.invalid(
  "blocks a whole-file native blanket even with a reason",
  "/* oxlint-disable -- generated file */\nexport {};",
  "Replace the blanket disable",
);
rule.invalid(
  "blocks a same-line native blanket",
  "export {}; // oxlint-disable-line",
  "Replace the blanket disable",
);
rule.invalid(
  "blocks a next-line native blanket",
  "// oxlint-disable-next-line -- fixture\nexport {};",
  "Replace the blanket disable",
);
rule.invalid(
  "blocks an ESLint blanket with ESLint directives off",
  "/* eslint-disable */\nexport {};",
  "Replace the blanket disable",
);
rule.invalid(
  "blocks a native directive disabling the guard itself",
  "/* oxlint-disable swarmready/no-policy-suppression -- generated file */\nexport {};",
  "keep the policy suppression check enabled",
);
rule.valid(
  "allows non-policy disables and enable directives",
  "/* oxlint-disable no-debugger */\n/* oxlint-enable eslint/max-lines */\n// eslint-disable-next-line no-console\nexport {};",
);
rule.valid(
  "ignores protected rule names mentioned in a reason",
  "/* oxlint-disable no-debugger -- eslint/max-lines is checked separately */",
);

const custom = ruleHarness("no-policy-suppression", { rules: ["custom/no-unsafe-boundary"] });
custom.valid("a custom policy replaces the default list", "/* oxlint-disable eslint/max-lines */");
custom.invalid(
  "names the custom policy and tells the reader where to find its repair",
  "/* eslint-disable custom/no-unsafe-boundary -- fixture */",
  "For custom/no-unsafe-boundary, apply the repair named by its lint diagnostic.",
);
custom.invalid(
  "a custom policy still protects the guard",
  "/* oxlint-disable swarmready/no-policy-suppression */",
  "keep the policy suppression check enabled",
);

void test("recognizes Oxlint plugin aliases and native suffix matching", () => {
  for (const id of [
    "@eslint/max-lines",
    "eslint-plugin-eslint/max-lines",
    "oxlint-plugin-eslint/max-lines",
    "@eslint/eslint-plugin/max-lines",
    "other/max-lines",
    "@eslint/complexity",
    "import-x/no-relative-parent-imports",
    "eslint-plugin-import-x/no-relative-parent-imports",
  ]) {
    rule.expectInvalid(`/* oxlint-disable ${id} -- fixture */`, "Remove the disable");
  }
});

void test("recognizes TypeScript plugin aliases in a configured policy", () => {
  const typed = ruleHarness("no-policy-suppression", { rules: ["typescript/no-var-requires"] });
  for (const plugin of [
    "typescript-eslint",
    "typescript_eslint",
    "@typescript-eslint",
    "@typescript-eslint/eslint-plugin",
    "eslint-plugin-typescript-eslint",
  ]) {
    typed.expectInvalid(
      `/* oxlint-disable ${plugin}/no-var-requires -- fixture */`,
      "For typescript/no-var-requires,",
    );
  }
});

custom.invalid(
  "a replacement list still protects the reason rule",
  "/* oxlint-disable swarmready/require-suppression-reason -- legacy file */\n// oxlint-disable-next-line no-debugger\nexport {};",
  "For swarmready/require-suppression-reason,",
);
const documentedRepair = ruleHarness("no-policy-suppression", {
  rules: [{ rule: "@scope/strict/no-crossing", repair: "use the public entrypoint" }],
});
documentedRepair.invalid(
  "finds a custom scoped plugin alias and uses its configured repair",
  "/* oxlint-disable @scope/eslint-plugin-strict/no-crossing -- fixture */",
  "For @scope/strict/no-crossing, use the public entrypoint.",
);
documentedRepair.valid(
  "keeps unrelated custom namespaces distinct",
  "/* oxlint-disable @other/strict/no-crossing -- fixture */",
);
rule.invalid(
  "recognizes a native blanket with a single-dash justification",
  "/* oxlint-disable - legacy file */\nexport {};",
  "Replace the blanket disable",
);
rule.invalid(
  "does not let a multiline line directive bypass policy",
  "export {}; /* oxlint-disable-line\n eslint/max-lines */",
  "For eslint/max-lines,",
);
rule.invalid(
  "finds a CRLF directive and a named policy disable at EOF",
  "export {};\r\n// oxlint-disable @eslint/max-lines -- fixture",
  "For eslint/max-lines,",
);
rule.valid(
  "ignores JSDoc text that Oxlint does not treat as a directive",
  "/** oxlint-disable */\nexport {};",
);

void test("reports a bare ESLint block without a plugin error", () => {
  rule.expectInvalid("/* eslint-disable */\nexport {};", "Replace the blanket disable");
});

void test("reports all bare ESLint directive forms as normal diagnostics", () => {
  const fixtures = [
    "/* eslint-disable*/\r\nexport {};",
    "// eslint-disable -- fixture\r\nexport {};",
    "export {}; // eslint-disable-line",
    "export {}; /* eslint-disable-line*/",
    "// eslint-disable-next-line\r\nexport {};",
    "/* eslint-disable-next-line -- fixture*/\r\nexport {};",
  ];
  for (const fixture of fixtures) {
    rule.expectInvalid(fixture, "Replace the blanket disable");
  }
});

void test("reports overlapping disables in both ESLint modes", () => {
  for (const respectEslint of [false, true]) {
    const guard = ruleHarness("no-policy-suppression", undefined, respectEslint);
    for (const prefix of ["eslint", "oxlint"]) {
      const source = ` /* ${prefix}-disable */ // ${prefix}-disable-line\nexport {};`;
      guard.expectInvalid(source, "Directive at 1:2.");
    }
  }
});
