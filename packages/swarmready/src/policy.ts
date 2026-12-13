import { globSync, readFileSync } from "node:fs";

import { normalizeRuleId } from "./rule-id.ts";
import { policyRule, reasonRule } from "./suppression.ts";

const directory = new URL("./policy/", import.meta.url);
const fallback = "apply the repair named by its lint diagnostic";
let defaultRepairs: Map<string, string> | undefined;

export function protectedRules(configured: unknown, guardId: string): Map<string, string> {
  const repairs = (defaultRepairs ??= new Map(
    globSync("**/*.txt", { cwd: directory })
      .sort()
      .map((file): [string, string] => {
        const relative = file.replaceAll("\\", "/");
        return [relative.slice(0, -4), readFileSync(new URL(relative, directory), "utf8").trim()];
      }),
  ));
  const policy = Array.isArray(configured) ? new Map<string, string>() : new Map(repairs);
  if (Array.isArray(configured)) {
    for (const entry of configured as unknown[]) {
      if (typeof entry === "string") {
        const id = normalizeRuleId(entry);
        policy.set(id, repairs.get(id) ?? fallback);
      } else if (
        typeof entry === "object" &&
        entry !== null &&
        "rule" in entry &&
        typeof entry.rule === "string"
      ) {
        const id = normalizeRuleId(entry.rule);
        const repair =
          "repair" in entry && typeof entry.repair === "string" ? entry.repair.trim() : "";
        policy.set(id, repair || (repairs.get(id) ?? fallback));
      }
    }
  }
  const reasonRepair =
    "keep the reason check enabled and explain each suppression with `-- <reason>`";
  const policyRepair = "keep the policy suppression check enabled";
  policy.set(reasonRule, reasonRepair);
  policy.set(policyRule, policyRepair);

  const namespace = guardId.slice(0, guardId.lastIndexOf("/"));
  if (namespace !== "swarmready") {
    policy.set(`${namespace}/require-suppression-reason`, reasonRepair);
    policy.set(guardId, policyRepair);
  }
  return policy;
}
