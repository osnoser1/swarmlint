import { globSync } from "node:fs";

import { definePlugin, type Rule } from "@oxlint/plugins";

const directory = new URL("./rules/", import.meta.url);
const rules: Record<string, Rule> = {};
for (const file of globSync("*.ts", { cwd: directory, exclude: ["*.test.ts"] }).sort()) {
  const rule = (await import(new URL(file, directory).href)) as { default: Rule };
  rules[file.slice(0, -3)] = rule.default;
}

export default definePlugin({ meta: { name: "swarmready" }, rules });
