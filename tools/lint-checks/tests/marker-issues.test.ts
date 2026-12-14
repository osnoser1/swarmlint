import assert from "node:assert/strict";
import test from "node:test";

import { failures, markers, query } from "../marker-issues.ts";

void test("collects standalone marker comments, not strings or block comments", () => {
  const source = [
    "const fixture = `",
    "// quarantine: #999 fixture",
    "`;",
    "/*",
    "// quarantine: #998 fixture",
    "*/",
    "// quarantine: #2 flaky",
    'test.skip("x", fn);',
    "// timing-exception: no-fixed-listen-ports #3 isolated",
    "listen();",
  ].join("\n");
  assert.deepEqual(markers("a.test.ts", source), [
    { path: "a.test.ts", line: 7, issue: "2" },
    { path: "a.test.ts", line: 9, issue: "3" },
  ]);
});

void test("reports each missing or closed marker and fails closed on bad responses", () => {
  const found = markers(
    "a.test.ts",
    "// quarantine: #2 flaky\n// quarantine: #2 flaky\n// quarantine: #3 flaky\n// quarantine: #4 flaky",
  );
  const issues = ["2", "3", "4"];
  const diagnostics = failures(found, issues, {
    data: { repository: { i0: { state: "CLOSED" }, i1: null, i2: { state: "OPEN" } } },
  });
  assert.equal(diagnostics.length, 3);
  assert.match(diagnostics[0] ?? "", /a.test.ts:1:.*#2.*reopen/u);
  assert.equal(
    failures(found, issues, {
      data: { repository: { i0: { state: "OPEN" }, i1: null, i2: { state: "OPEN" } } },
      errors: [{ type: "NOT_FOUND", path: ["repository", "i1"] }],
    }).length,
    1,
  );
  assert.throws(() =>
    failures(found, issues, {
      data: { repository: { i0: { state: "OPEN" }, i1: null, i2: { state: "OPEN" } } },
      errors: [{ type: "FORBIDDEN", path: ["repository", "i1"] }],
    }),
  );
  assert.throws(() => failures(found, issues, { errors: [{}] }));
  assert.throws(() => failures(found, issues, { data: { repository: {} } }));
  assert.match(query(issues), /i0:issue\(number:2\).*i2:issue\(number:4\)/u);
});
