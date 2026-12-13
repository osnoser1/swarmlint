import { test } from "node:test";

import fc from "fast-check";

import { ruleHarness } from "../test/rule-harness.ts";

const rule = ruleHarness("require-suppression-reason");
const fix = "Append `-- <reason>`";
const templates = [
  "/* PREFIX-disable no-debuggerREASON */\nexport {};",
  "// PREFIX-disable no-debuggerREASON\nexport {};",
  "export {}; // PREFIX-disable-line no-debuggerREASON",
  "/* PREFIX-disable-line no-debuggerREASON */ export {};",
  "// PREFIX-disable-next-line no-debuggerREASON\nexport {};",
  "/* PREFIX-disable-next-line no-debuggerREASON */\nexport {};",
];

void test("requires an inline reason for every lint directive form", () => {
  for (const prefix of ["eslint", "oxlint"]) {
    for (const template of templates) {
      const fixture = template.replace("PREFIX", prefix);
      rule.expectValid(fixture.replace("REASON", " -- generated fixture"));
      rule.expectInvalid(fixture.replace("REASON", ""), fix);
    }
  }
});

rule.invalid(
  "rejects a blank reason",
  "// oxlint-disable-next-line no-debugger --   \nexport {};",
  fix,
);
rule.invalid(
  "rejects an explanation on the preceding line",
  "// Explanation above.\n/* eslint-disable no-debugger */",
  fix,
);
rule.invalid(
  "reports a native blanket block with no reason",
  "/* oxlint-disable */\nexport {};",
  fix,
);
rule.invalid(
  "reports a native inline directive that would hide the guard",
  "export {}; // oxlint-disable-line swarmready/require-suppression-reason",
  fix,
);
rule.valid(
  "allows a nonempty reason from the catalog contract",
  "/* oxlint-disable no-debugger -- x */",
);
rule.valid(
  "ignores enable directives and text",
  '/* eslint-enable no-debugger */\n/* oxlint-enable */\nexport const example = "// @ts-expect-error";',
);
rule.valid("ignores other TypeScript directives", "// @ts-ignore\n// @ts-nocheck\nexport {};");
rule.invalid(
  "catches a pragma prefix that TypeScript treats as a directive",
  "// @ts-expect-error-documentation\nexport {};",
  fix,
);
rule.invalid(
  "catches a pragma on the last line of a block comment",
  "/* description\n * @ts-expect-error */\nexport {};",
  fix,
);
rule.valid(
  "ignores a pragma that TypeScript does not read in a block comment",
  "/* @ts-expect-error\n * description */\nexport {};",
);
rule.invalid(
  "requires the two-hyphen separator",
  "/* eslint-disable no-debugger --- fixture */",
  fix,
);
rule.invalid("requires a TypeScript reason", "// @ts-expect-error\nexport {};", fix);
rule.invalid(
  "requires the TypeScript delimiter",
  "// @ts-expect-error the fixture is intentionally invalid\nexport {};",
  fix,
);
rule.invalid(
  "requires a TypeScript reason after the delimiter",
  "/* @ts-expect-error -- */\nexport {};",
  fix,
);
rule.valid(
  "accepts line, triple-slash and block TypeScript reasons",
  "// @ts-expect-error -- regression setup\nexport {};\n/// @ts-expect-error -- fixture\nexport {};\n/* @ts-expect-error -- fixture */\nexport {};",
);

void test("accepts seeded nonempty explanations and rejects whitespace-only explanations", () => {
  fc.assert(
    fc.property(
      fc.constantFrom(...templates),
      fc.constantFrom("eslint", "oxlint"),
      fc.stringMatching(/^[a-z][a-z ]{0,30}$/u),
      fc.stringMatching(/^[ \t]{0,10}$/u),
      (template, prefix, reason, spaces) => {
        const fixture = template.replace("PREFIX", prefix);
        rule.expectValid(fixture.replace("REASON", ` -- ${reason}`));
        rule.expectInvalid(fixture.replace("REASON", ` -- ${spaces}`), fix);
      },
    ),
    { seed: 4_129, numRuns: 10 },
  );
});

rule.invalid(
  "blocks a justified directive that disables the reason rule",
  "/* oxlint-disable swarmready/require-suppression-reason -- legacy file */\n// oxlint-disable-next-line no-debugger\nexport {};",
  "Keep swarmready/require-suppression-reason enabled",
);
rule.invalid(
  "blocks a justified native blanket at file scope",
  "/* oxlint-disable -- legacy file */\n// oxlint-disable-next-line no-debugger\nexport {};",
  "Keep swarmready/require-suppression-reason enabled",
);
void test("reports a bare ESLint blanket without a plugin error", () => {
  rule.expectInvalid(
    "/* eslint-disable */\nexport {};",
    "Keep swarmready/require-suppression-reason enabled",
  );
});

rule.invalid("checks a TS directive on a CRLF line", "// @ts-expect-error\r\nexport {};", fix);
rule.invalid(
  "checks a directive at EOF",
  "export {};\n// eslint-disable-next-line no-debugger",
  fix,
);
rule.valid(
  "ignores JSDoc text that Oxlint does not treat as a directive",
  "/** oxlint-disable */\nexport {};",
);

void test("the reason guard reports blanket disables in both ESLint modes", () => {
  for (const respectEslint of [false, true]) {
    const guard = ruleHarness("require-suppression-reason", undefined, respectEslint);
    for (const prefix of ["eslint", "oxlint"]) {
      guard.expectInvalid(`/* ${prefix}-disable */\r\nexport {};`, fix);
      guard.expectInvalid(`/* ${prefix}-disable -- x */\r\nexport {};`, fix);
      guard.expectInvalid(`export {}; // ${prefix}-disable-line\r\n`, fix);
      guard.expectInvalid(
        ` /* ${prefix}-disable */ // ${prefix}-disable-line\nexport {};`,
        "Directive at 1:2.",
      );
      guard.expectInvalid(
        `/* ${prefix}-disable no-alert, swarmready/require-suppression-reason -- x */\r\nexport {};`,
        fix,
      );
    }
  }
});
