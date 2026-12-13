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
