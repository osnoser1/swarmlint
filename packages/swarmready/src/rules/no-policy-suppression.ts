import { defineRule } from "@oxlint/plugins";

import { protectedRules } from "../policy.ts";
import { disablesRule } from "../rule-id.ts";
import { getSuppression, reportDisable } from "../suppression.ts";

export default defineRule({
  meta: {
    type: "problem",
    docs: { description: "Keep project-wide lint policy rules out of inline disable directives." },
    schema: [
      {
        type: "object",
        properties: {
          rules: {
            type: "array",
            items: {
              anyOf: [
                { type: "string", minLength: 1 },
                {
                  type: "object",
                  required: ["rule"],
                  properties: {
                    rule: { type: "string", minLength: 1 },
                    repair: { type: "string", minLength: 1 },
                  },
                  additionalProperties: false,
                },
              ],
            },
          },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const option = context.options[0];
    const configured =
      option !== null && typeof option === "object" && !Array.isArray(option)
        ? option.rules
        : undefined;
    let policy: Map<string, string> | undefined;

    return {
      Program() {
        for (const node of context.sourceCode.getAllComments()) {
          const directive = getSuppression(node);
          if (directive === undefined) continue;
          policy ??= protectedRules(configured, context.id);
          if (directive.rules.length === 0) {
            reportDisable(
              context,
              directive,
              `Replace the blanket disable with named non-policy rules or remove it and apply the lint fixes. This directive covers ${Array.from(policy.keys()).join(", ")}. Put any project-wide exception in reviewed policy configuration.`,
            );
            continue;
          }

          const repairs = Array.from(policy)
            .filter(([id]) => disablesRule(directive.rules, id))
            .map(([id, repair]) => `For ${id}, ${repair}.`);
          if (repairs.length === 0) continue;
          reportDisable(
            context,
            directive,
            `Remove the disable and apply the repair. ${repairs.join(" ")} Put any project-wide exception in reviewed policy configuration.`,
          );
        }
      },
    };
  },
});
