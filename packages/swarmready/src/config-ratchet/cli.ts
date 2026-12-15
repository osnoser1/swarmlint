#!/usr/bin/env node

import { parseArgs } from "node:util";

import { describe, regressions } from "./compare.ts";
import { canonicalJson, loadConfig, parseObject, repositoryPath, type Config } from "./config.ts";
import { addedFragments, nestedConfigs, readBlob, repositoryRoot, revisions } from "./git.ts";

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

function checkConfig(config: string, before: Config, after: Config, base: string, head: string) {
  const changes = regressions(before, after);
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

function snapshot(commit: string, config: string): Config | undefined {
  const source = readBlob(commit, config);
  return source === undefined ? undefined : loadConfig(commit, config, source);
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
  const oldRoot = snapshot(base, config);
  const newRoot = snapshot(head, config);
  if (newRoot === undefined) {
    throw new Error(
      `${JSON.stringify(config)} is missing at HEAD. Restore the tracked Oxlint config or correct --config.`,
    );
  }
  if (oldRoot !== undefined) checkConfig(config, oldRoot, newRoot, base, head);

  const headPaths = nestedConfigs(head);
  const basePaths = new Set(base === head ? headPaths : nestedConfigs(base));
  const after = new Map([[config, newRoot]]);
  for (const path of headPaths) {
    if (path === config) continue;
    const current = snapshot(head, path);
    if (current !== undefined) after.set(path, current);
  }
  for (const path of [...new Set([...basePaths, ...headPaths])].sort()) {
    if (path === config) continue;
    const previous = (basePaths.has(path) ? snapshot(base, path) : undefined) ?? oldRoot ?? newRoot;
    // A removed config exposes its subtree to the nearest surviving config.
    let current = after.get(path);
    for (let slash = path.lastIndexOf("/"); current === undefined && slash > 0;) {
      const parent = path.slice(0, slash);
      current = after.get(`${parent}/.oxlintrc.json`);
      slash = parent.lastIndexOf("/");
    }
    checkConfig(path, previous, current ?? newRoot, base, head);
  }
}

try {
  main();
} catch (error) {
  const detail = error instanceof Error ? error.message : String(error);
  console.error(`${name}: ${detail.replaceAll(/\s+/gu, " ")} Run ${name} --help for options.`);
  process.exitCode = 2;
}
