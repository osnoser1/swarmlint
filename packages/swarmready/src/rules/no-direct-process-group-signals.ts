import { defineRule } from "@oxlint/plugins";

import { isKill, unwrap } from "./process/kill.ts";

export default defineRule({
  meta: {
    type: "problem",
    docs: { description: "Route direct process-group signals through the teardown owner." },
    schema: [
      {
        type: "object",
        properties: { ownerFunction: { type: "string", pattern: "\\S" } },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const option = context.options[0] as { ownerFunction?: string } | undefined;
    const configuredOwner = option?.ownerFunction?.trim() ?? "";
    const owner =
      configuredOwner === "" ? "the process-group owner's signaling function" : configuredOwner;
    const { sourceCode } = context;
    return {
      CallExpression(node) {
        const [pid] = node.arguments;
        if (pid === undefined) return;
        const target = unwrap(pid);
        if (
          target?.type !== "UnaryExpression" ||
          target.operator !== "-" ||
          !isKill(sourceCode, node.callee)
        )
          return;
        context.report({
          node,
          message: `Direct process-group signal via ${sourceCode.getText(node.callee)}(${sourceCode.getText(pid)}). Use ${owner}.`,
        });
      },
    };
  },
});
