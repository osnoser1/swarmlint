import { definePlugin, defineRule } from "@oxlint/plugins";

import { disablesRule } from "../packages/swarmready/src/rule-id.ts";
import { getSuppression, reportDisable } from "../packages/swarmready/src/suppression.ts";

const suppressions = defineRule({
  meta: {
    type: "problem",
    docs: { description: "Count inline suppressions for the rule selected by the Git ratchet." },
    schema: [{ type: "string" }],
  },
  create(context) {
    const rule = context.options[0];
    if (typeof rule !== "string")
      throw new Error("Configure ratchet/suppressions with a rule name.");
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          const directive = getSuppression(comment);
          if (directive !== undefined && disablesRule(directive.rules, rule)) {
            reportDisable(context, directive, "Inline lint suppression.");
          }
        }
      },
    };
  },
});

export default definePlugin({ meta: { name: "ratchet" }, rules: { suppressions } });
