import assert from "node:assert/strict";
import { test } from "node:test";

import type { Comment } from "@oxlint/plugins";
import fc from "fast-check";

import { getSuppression, reportDisable } from "./suppression.ts";

function comment(type: Comment["type"], value: string): Comment {
  const position = { line: 1, column: 0 };
  return {
    type,
    value,
    start: 0,
    end: value.length,
    range: [0, value.length],
    loc: { start: position, end: position },
  };
}

void test("parses blanket and named directives from either comment style", () => {
  const prefixes = ["eslint", "oxlint"];
  const forms = ["disable", "disable-line", "disable-next-line"];
  const types = ["Block", "Line"] as const;
  const tails = [
    { text: "", rules: [], hasReason: false },
    { text: " ", rules: [], hasReason: false },
    { text: " -- fixture", rules: [], hasReason: true },
    { text: " max-lines", rules: ["max-lines"], hasReason: false },
    { text: " max-lines ", rules: ["max-lines"], hasReason: false },
    { text: " max-lines -- fixture", rules: ["max-lines"], hasReason: true },
  ];

  for (const prefix of prefixes) {
    for (const form of forms) {
      for (const type of types) {
        for (const { text, rules, hasReason } of tails) {
          const node = comment(type, ` ${prefix}-${form}${text}`);
          assert.deepEqual(getSuppression(node), {
            node,
            rules,
            hasReason,
          });
        }
      }
    }
  }
});

void test("parses a CRLF block directive and its reason", () => {
  const node = comment("Block", " oxlint-disable-line\r\n max-lines -- fixture\r\n");
  assert.deepEqual(getSuppression(node), {
    node,
    rules: ["max-lines"],
    hasReason: true,
  });
});

void test("reporting arbitrary suppression comments never throws", () => {
  const context = { sourceCode: { lines: ["fixture"] }, report() {} };

  function reportComment(type: Comment["type"], text: string): void {
    const directive = getSuppression(comment(type, text));
    if (directive !== undefined) reportDisable(context, directive, "Remove the directive.");
  }

  fc.assert(
    fc.property(
      fc.constantFrom<Comment["type"]>("Block", "Line", "Shebang"),
      fc.constantFrom("eslint", "oxlint"),
      fc.constantFrom("disable", "disable-line", "disable-next-line"),
      fc.string({ unit: "binary" }),
      (type, prefix, form, text) => {
        assert.doesNotThrow(() => reportComment(type, text));
        assert.doesNotThrow(() => reportComment(type, ` ${prefix}-${form} ${text}`));
        assert.doesNotThrow(() => reportComment(type, ` ${prefix}-${form} -- ${text}`));
      },
    ),
    { seed: 2_526, numRuns: 500 },
  );
});

void test("identifies positions inside single-file component script blocks", () => {
  for (const filename of ["fixture.vue", "fixture.svelte", "fixture.astro"]) {
    let message = "";
    const directive = getSuppression(comment("Block", " oxlint-disable "));
    assert.ok(directive);
    reportDisable(
      {
        filename,
        sourceCode: { lines: ["fixture"] },
        report(report) {
          message = String(report.message);
        },
      },
      directive,
      "Remove it.",
    );
    assert.match(message, /Directive at 1:1 in the <script> block\./u);
  }
});
