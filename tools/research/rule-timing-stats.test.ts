import assert from "node:assert/strict";
import test from "node:test";

import { timePairs } from "./rule-timing-stats.ts";

void test("discards warm-up, alternates the pairs, and reports medians and the paired range", async () => {
  const sides: string[] = [];
  const times = [100, 200, 5, 3, 21, 20, 1.1234, 7, 4, 12];
  const result = await timePairs(4, false, (side) => {
    sides.push(side);
    const rules = side === "control" ? 0 : 1;
    return Promise.resolve({ ms: times.shift() ?? 0, scope: { rules, diagnostics: rules } });
  });
  assert.deepEqual(sides, [
    "control",
    "toggled",
    "toggled",
    "control",
    "control",
    "toggled",
    "toggled",
    "control",
    "control",
    "toggled",
  ]);
  assert.deepEqual(result, {
    control: { rules: 0, diagnostics: 0, medianMs: 5.5 },
    toggled: { rules: 1, diagnostics: 1, medianMs: 8.5 },
    medianDelta: 0.5,
    range: [-5.877, 8],
  });
});

void test("rejects a change in diagnostic count after warm-up", async () => {
  let calls = 0;
  await assert.rejects(
    timePairs(1, true, (side) =>
      Promise.resolve({
        ms: 1,
        scope: { rules: side === "control" ? 1 : 0, diagnostics: ++calls === 3 ? 1 : 0 },
      }),
    ),
    /diagnostic counts changed/u,
  );
});
