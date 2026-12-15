#!/usr/bin/env node

import { parseArgs } from "node:util";

import { describe, regressions } from "./compare.ts";
import { canonicalJson, loadConfig, parseObject, repositoryPath } from "./config.ts";
import { addedFragments, readBlob, repositoryRoot, revisions } from "./git.ts";

const name = "swarmready-config-ratchet";
const usage = `Usage: ${name} --base <target-ref> [--config <repo-relative-json-path>]`;

function exceptions(
  directory: string,
  changes: ReturnType<typeof regressions>,
  base: string,
  head: string,
): void {
  for (const file of addedFragments(base, head, directory)) {
    const fragment = parseObject(readBlob(head, file) ?? "", file);
    const change: unknown = fragment["change"];
    const reason: unknown = fragment["reason"];
    if (!Array.isArray(change) || typeof reason !== "string" || reason.trim() === "") {
      throw new Error(
        `${JSON.stringify(file)} must contain a change array and provide a nonempty reason. Update or remove this exception fragment.`,
      );
    }
    if (changes.delete(canonicalJson(change))) {
      console.log(`${name}: applied ${JSON.stringify(file)}: ${canonicalJson({ change, reason })}`);
    }
  }
}

function main(): void {
  const { values } = parseArgs({
    options: {
      base: { type: "string" },
      config: { type: "string", default: ".oxlintrc.json" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help === true) {
    console.log(usage);
    return;
  }
  if (values.base === undefined || values.base === "") throw new Error(usage);
  const config = repositoryPath(values.config);
  process.chdir(repositoryRoot());
  const { base, head } = revisions(values.base);
  const before = readBlob(base, config);
  const after = readBlob(head, config);
  if (after === undefined) {
    throw new Error(
      `${JSON.stringify(config)} is missing at HEAD. Restore the tracked Oxlint config or correct --config.`,
    );
  }
  if (before === undefined) return;

  const changes = regressions(loadConfig(base, config, before), loadConfig(head, config, after));
  const directory = `.swarmready/config-ratchet/${config}/`;
  exceptions(directory, changes, base, head);
  for (const key of [...changes.keys()].sort()) {
    const change = changes.get(key);
    if (change === undefined) continue;
    console.error(
      `${JSON.stringify(config)}: ${name}: ${describe(change)}. Restore the policy or put the exception in reviewed configuration by adding a new .json file under ${JSON.stringify(directory)}. Replace "..." with your reason in ${canonicalJson({ change, reason: "..." })}`,
    );
  }
  if (changes.size > 0) process.exitCode = 1;
}

try {
  main();
} catch (error) {
  const detail = error instanceof Error ? error.message : String(error);
  console.error(`${name}: ${detail.replaceAll(/\s+/gu, " ")} Run ${name} --help for options.`);
  process.exitCode = 2;
}
