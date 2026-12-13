import { defineRule } from "@oxlint/plugins";

import { disablesRule, normalizeRuleId } from "../rule-id.ts";
import { getSuppression, reportDisable } from "../suppression.ts";

const message =
  "Append `-- <reason>` to explain the blocked repair, or fix the code and remove the directive.";
const tsExpectError = /^[\s/*]*@ts-expect-error/u;
const tsReason = /^\s+--\s+\S/u;

export default defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Require an inline explanation for lint and TypeScript suppressions." },
  },
  create(context) {
    const { sourceCode } = context;
    const id = normalizeRuleId(context.id);
    return {
      Program() {
        for (const comment of sourceCode.getAllComments()) {
          if (comment.type === "Shebang") continue;
          const directive = getSuppression(comment);
          if (directive !== undefined) {
            if (disablesRule(directive.rules, id)) {
              reportDisable(
                context,
                directive,
                `Keep ${id} enabled. Replace the blanket or self-disable directive with named rules that can be suppressed. ${message}`,
              );
            } else if (!directive.hasReason) {
              reportDisable(context, directive, message);
            }
            continue;
          }

          // TypeScript checks the last line of a block comment for the pragma.
          const line = comment.value.split(/\r\n?|[\n\u2028\u2029]/u).at(-1) ?? "";
          const match = tsExpectError.exec(line);
          if (match !== null && !tsReason.test(line.slice(match[0].length))) {
            context.report({ loc: comment.loc, message });
          }
        }
      },
    };
  },
});
