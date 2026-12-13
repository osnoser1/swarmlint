import { defineRule, type Context } from "@oxlint/plugins";

import { disabledRules, reportDisable } from "../suppression.ts";

const defaultRepairs = new Map([
  ["eslint/complexity", "extract branches into smaller functions"],
  ["eslint/max-depth", "flatten nested control flow"],
  ["eslint/max-lines", "split the file by responsibility"],
  ["eslint/max-lines-per-function", "extract a cohesive function"],
  ["eslint/max-params", "group related parameters into an options object"],
  ["eslint/max-statements", "extract a cohesive function"],
  ["eslint/no-restricted-imports", "use the permitted entrypoint named by the lint diagnostic"],
  ["import/no-relative-parent-imports", "use the public package entrypoint"],
  ["oxc/no-barrel-file", "import from the owning module"],
  ["swarmready/no-internal-barrels", "import from the owning module"],
  ["swarmready/no-file-handoff-by-existence", "wait for an explicit readiness signal"],
  ["swarmready/no-fixed-listen-ports", "listen on port 0 and use the assigned port"],
  ["swarmready/no-long-fixed-sleeps", "wait for the condition or event that signals completion"],
  ["swarmready/no-real-time-sleeps", "use an explicitly advanced test clock"],
  ["swarmready/no-short-runtime-timeouts", "use the configured test timeout floor"],
  ["swarmready/no-skipped-node-tests", "use a tracked quarantine or an explicit capability check"],
  ["swarmready/no-unit-child-processes", "inject a test double or use the process-test lane"],
  ["swarmready/no-wall-clock-assertions", "assert observable behavior or use a controlled clock"],
  ["swarmready/require-suppression-reason", "explain each suppression with `-- <reason>`"],
]);

function protectedRules(context: Context): Map<string, string> {
  const option = context.options[0];
  const configured =
    option !== null && typeof option === "object" && !Array.isArray(option)
      ? option.rules
      : undefined;
  const policy = new Map<string, string>();
  const ruleIds = Array.isArray(configured) ? configured : defaultRepairs.keys();
  for (const id of ruleIds) {
    if (typeof id !== "string") continue;
    policy.set(id, defaultRepairs.get(id) ?? "apply the repair named by its lint diagnostic");
  }
  policy.set(context.id, "keep the policy suppression check enabled");
  return policy;
}

export default defineRule({
  meta: {
    type: "problem",
    docs: { description: "Keep project-wide lint policy rules out of inline disable directives." },
    schema: [
      {
        type: "object",
        properties: { rules: { type: "array", items: { type: "string", minLength: 1 } } },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    return {
      Program() {
        const directives = context.sourceCode
          .getDisableDirectives()
          .directives.filter((directive) => directive.type !== "enable");
        if (directives.length === 0) return;
        const policy = protectedRules(context);
        // Oxlint also accepts unqualified native rule names.
        const aliases = new Map<string, string>();
        for (const id of policy.keys()) aliases.set(id.split("/").at(-1) ?? id, id);

        for (const directive of directives) {
          const rules = disabledRules(directive.value);
          if (rules.length === 0) {
            reportDisable(
              context,
              directive,
              rules,
              `Replace the blanket disable with named non-policy rules or remove it and apply the lint fixes. This directive covers ${Array.from(policy.keys()).join(", ")}. Put any project-wide exception in reviewed policy configuration.`,
            );
            continue;
          }

          const protectedIds = new Set(
            rules
              .map((id) => (policy.has(id) ? id : aliases.get(id)))
              .filter((id) => id !== undefined),
          );
          if (protectedIds.size === 0) continue;
          const repairs = Array.from(protectedIds, (id) => `For ${id}, ${policy.get(id)}.`);
          reportDisable(
            context,
            directive,
            rules,
            `Remove the disable and apply the repair. ${repairs.join(" ")} Put any project-wide exception in reviewed policy configuration.`,
          );
        }
      },
    };
  },
});
