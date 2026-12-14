import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test } from "node:test";
import type { TestEvent } from "node:test/reporters";

import report from "./gates-reporter.ts";

void test("reporter caps leaf failures and counts omitted names", async () => {
  function* events(): Generator<TestEvent> {
    for (let index = 0; index < 55; index++) {
      yield {
        type: "test:fail",
        data: { name: `failure ${index}\nmore`, details: { error: {} } },
      } as unknown as TestEvent;
    }
    yield {
      type: "test:fail",
      data: { name: "parent", details: { error: { failureType: "subtestsFailed" } } },
    } as unknown as TestEvent;
  }
  const lines: string[] = [];
  for await (const line of report(Readable.from(events()) as AsyncIterable<TestEvent>))
    lines.push(line);
  assert.equal(lines.length, 51);
  assert.equal(lines[0], "✖ failure 0 more\n");
  assert.equal(lines.at(-1), "… 5 additional failing tests omitted\n");
});
