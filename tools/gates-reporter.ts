import type { TestEvent } from "node:test/reporters";

// Test workers must not pass the gate's reporters to nested test runs.
if (
  process.env.NODE_TEST_CONTEXT !== undefined &&
  process.env.SWARMREADY_GATE_NODE_OPTIONS !== undefined
) {
  process.env.NODE_OPTIONS = process.env.SWARMREADY_GATE_NODE_OPTIONS;
  delete process.env.SWARMREADY_GATE_NODE_OPTIONS;
}

const limit = 50;
const nameLimit = 512;

export default async function* report(source: AsyncIterable<TestEvent>): AsyncGenerator<string> {
  let failures = 0;
  for await (const event of source) {
    if (event.type !== "test:fail") continue;
    const error = event.data.details.error as Error & { failureType?: string };
    if (error.failureType === "subtestsFailed") continue;
    failures++;
    if (failures <= limit) {
      const name = event.data.name.slice(0, nameLimit).replaceAll(/\s+/gu, " ");
      yield `✖ ${name}\n`;
    }
  }
  if (failures > limit) yield `… ${failures - limit} additional failing tests omitted\n`;
}
