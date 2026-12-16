import { statSync } from "node:fs";
import path from "node:path";

import { gitFiles } from "../git.ts";
import { array, object } from "./io.ts";
import { readRuleConfig } from "./measure-rules.ts";

const packageDir = "packages/swarmready";
const builtPlugin = `${packageDir}/dist/index.js`;

export function checkBuiltPlugin(
  root: string,
  directory: string,
  config: Record<string, unknown>,
): void {
  const entry = path.join(root, builtPlugin);
  if (!usesPlugin(directory, config, entry, new Set())) return;

  const built = statSync(entry, { throwIfNoEntry: false });
  if (built === undefined) {
    throw new Error(
      "The swarmready plugin build is missing. Run pnpm build in the measured checkout.",
    );
  }
  const inputs = gitFiles(root, [
    "--",
    `${packageDir}/src`,
    `${packageDir}/tsconfig.build.json`,
    `${packageDir}/package.json`,
    "tsconfig.json",
    "pnpm-lock.yaml",
    "tools/package-assets.ts",
    `:(exclude)${packageDir}/src/test/**`,
    `:(exclude,glob)${packageDir}/src/**/*.test.ts`,
  ]);
  if (inputs.some((file) => statSync(path.join(root, file)).mtimeMs > built.mtimeMs)) {
    throw new Error(
      "The swarmready plugin build is stale. Run pnpm build in the measured checkout.",
    );
  }
}

function usesPlugin(
  directory: string,
  config: Record<string, unknown>,
  entry: string,
  seen: Set<string>,
): boolean {
  if (
    array(config.jsPlugins).some((plugin) => {
      const specifier = typeof plugin === "string" ? plugin : object(plugin).specifier;
      return typeof specifier === "string" && path.resolve(directory, specifier) === entry;
    })
  )
    return true;

  for (const parent of array(config.extends)) {
    if (typeof parent !== "string") continue;
    const file = path.resolve(directory, parent);
    if (seen.has(file) || statSync(file, { throwIfNoEntry: false })?.isFile() !== true) continue;
    seen.add(file);
    if (usesPlugin(path.dirname(file), readRuleConfig(file), entry, seen)) return true;
  }
  return false;
}
