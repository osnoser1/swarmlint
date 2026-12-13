import { defineRule } from "@oxlint/plugins";

import { member, property, resolve, value } from "./test-determinism/ast.ts";
import { exemption, runtimeFile, timingOptions } from "./test-determinism/policy.ts";

export default defineRule({
  meta: { type: "problem", schema: timingOptions() },
  create(context) {
    const runtimeLane = runtimeFile(context);
    const { sourceCode } = context;
    return {
      CallExpression(node) {
        if (member(node.callee) !== "listen") return;
        const argument = node.arguments[0];
        if (argument === undefined) return;
        const first = resolve(sourceCode, argument);
        const port = value(
          sourceCode,
          first.type === "ObjectExpression" ? property(first, "port")?.value : first,
        );
        const numeric = typeof port === "string" && /^\d+$/u.test(port) ? Number(port) : port;
        if (
          typeof numeric !== "number" ||
          !Number.isInteger(numeric) ||
          numeric <= 0 ||
          numeric > 65535
        )
          return;
        if (runtimeLane && exemption(context, node)) return;
        context.report({
          node,
          message: `listen uses fixed TCP port ${numeric}. Call server.listen(0), await the listening event and read the assigned port from server.address().`,
        });
      },
    };
  },
});
