import { globSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { definePlugin, type Rule } from "@oxlint/plugins";

const directory = new URL("./rules/", import.meta.url);
const extension = import.meta.url.endsWith(".ts") ? ".ts" : ".js";
const rules: Record<string, Rule> = {};
for (const file of globSync(`*${extension}`, {
  cwd: directory,
  exclude: [`*.test${extension}`],
}).sort()) {
  const path = new URL(file, directory);
  const { default: rule } = (await import(path.href)) as { default?: unknown };
  if (!isRule(rule)) {
    throw new Error(
      `${fileURLToPath(path)}: expected a default-exported rule; move helpers outside src/rules/.`,
    );
  }
  rules[file.slice(0, -3)] = rule;
}

export default definePlugin({ meta: { name: "swarmready" }, rules });

function isRule(value: unknown): value is Rule {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    (("create" in value && typeof value.create === "function") ||
      ("createOnce" in value && typeof value.createOnce === "function"))
  );
}
