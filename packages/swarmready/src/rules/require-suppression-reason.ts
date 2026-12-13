import { defineRule } from "@oxlint/plugins";

import { disabledRules, reportDisable } from "../suppression.ts";

const message =
  "Append `-- <reason>` to explain the blocked repair, or fix the code and remove the directive.";
const lintSeparator = /\s(-{2,})\s/u;
const tsExpectError = /^[\s/*]*@ts-expect-error/u;
const tsReason = /^\s+--\s+\S/u;

export default defineRule({
  meta: {
    type: "suggestion",
    docs: { description: "Require an inline explanation for lint and TypeScript suppressions." },
  },
  create(context) {
    const { sourceCode } = context;
    return {
      Program() {
        for (const directive of sourceCode.getDisableDirectives().directives) {
          if (directive.type === "enable") continue;
          if (
            directive.justification !== "" &&
            lintSeparator.exec(directive.node.value)?.[1] === "--"
          ) {
            continue;
          }
          reportDisable(context, directive, disabledRules(directive.value), message);
        }

        for (const comment of sourceCode.getAllComments()) {
          if (comment.type === "Shebang") continue;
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
