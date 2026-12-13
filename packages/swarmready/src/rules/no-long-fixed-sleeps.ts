import { defineRule } from "@oxlint/plugins";

import { controlled } from "./test-determinism/clock.ts";
import { exemption, runtimeFile, threshold } from "./test-determinism/policy.ts";
import { timer } from "./test-determinism/timers.ts";

export default defineRule({
  meta: {
    type: "problem",
    schema: [
      {
        type: "object",
        properties: { maxFixedSleepMs: { type: "number", minimum: 0, exclusiveMinimum: true } },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const maximum = threshold(context, "maxFixedSleepMs", 1000);
    return {
      CallExpression(node) {
        const wait = timer(context, node);
        if (typeof wait?.delay !== "number" || !Number.isFinite(wait.delay) || wait.delay < maximum)
          return;
        if (controlled(context, node, wait.name)) return;
        if (runtimeFile.test(context.filename) && exemption(context, node)) return;
        context.report({
          node,
          message: `${wait.name} waits a fixed ${wait.delay} ms. Await a completion signal or use bounded backoff with a deadline and a positive readiness predicate.`,
        });
      },
    };
  },
});
