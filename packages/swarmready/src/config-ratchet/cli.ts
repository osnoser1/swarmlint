#!/usr/bin/env node

import { posix } from "node:path";
import { parseArgs } from "node:util";

import { describe, regressions } from "./compare.ts";
import { canonicalJson, loadConfig, parseObject, repositoryPath, type Config } from "./config.ts";
import { externalIgnores } from "./external-ignores.ts";
import {
  addedFragments,
  changedPaths,
  emptyTree,
  nestedConfigs,
  readBlob,
  repositoryRoot,
  revisions,
} from "./git.ts";

const name = "swarmready-config-ratchet";
const usage = `Usage: ${name} --base <target-ref> [--config <repo-relative-json-path>]`;

/** Keep one output line per entry: JSON leaves U+0085, U+2028 and U+2029 unescaped. */
function oneLine(text: string): string {
  return text.replaceAll(
    /[\u0085\u2028\u2029]/gu,
    (char) => `\\u${char.codePointAt(0)?.toString(16).padStart(4, "0")}`,
  );
}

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
      console.log(
        oneLine(`${name}: applied ${JSON.stringify(file)}: ${canonicalJson({ change, reason })}`),
      );
    }
  }
}

function reportRegressions(
  config: string,
  changes: ReturnType<typeof regressions>,
  base: string,
  head: string,
) {
  const directory = `.swarmready/config-ratchet/${config}/`;
  exceptions(directory, changes, base, head);
  for (const key of [...changes.keys()].sort()) {
    const change = changes.get(key);
    if (change === undefined) continue;
    console.error(
      oneLine(
        `${JSON.stringify(config)}: ${name}: ${describe(change)}. Restore the policy or put the exception in reviewed configuration by adding a new .json file under ${JSON.stringify(directory)}. Replace "..." with your reason in ${canonicalJson({ change, reason: "..." })}`,
      ),
    );
  }
  if (changes.size > 0) process.exitCode = 1;
}

function snapshot(commit: string) {
  const cache = new Map<string, Config>();
  return (file: string): Config | undefined => {
    const cached = cache.get(file);
    if (cached !== undefined) return cached;
    const source = readBlob(commit, file);
    return source === undefined ? undefined : loadConfig(commit, file, source, cache);
  };
}

type Nested = Map<string, { file: string; config: Config }>;

function loadNested(paths: string[], load: ReturnType<typeof snapshot>, tolerateInvalid: boolean) {
  const files = new Map<string, string | undefined>();
  for (const file of paths) {
    const directory = posix.dirname(file);
    if (files.has(directory)) {
      if (!tolerateInvalid) {
        throw new Error(
          `Both ${JSON.stringify(`${directory}/.oxlintrc.json`)} and ${JSON.stringify(`${directory}/.oxlintrc.jsonc`)} exist at HEAD. Keep one config file per directory.`,
        );
      }
      files.set(directory, undefined);
    } else {
      files.set(directory, file);
    }
  }
  const configs: Nested = new Map();
  for (const [directory, file] of files) {
    if (file === undefined) continue;
    try {
      const config = load(file);
      if (config !== undefined) configs.set(directory, { file, config });
    } catch (error) {
      if (!tolerateInvalid) throw error;
    }
  }
  return configs;
}

function applicableConfig(configs: Nested, directory: string, root: Config): Config {
  for (let path = directory; path !== "."; path = posix.dirname(path)) {
    const entry = configs.get(path);
    if (entry !== undefined) return entry.config;
  }
  return root;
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
  const loadHead = snapshot(head);
  const newRoot = loadHead(config);
  if (newRoot === undefined) {
    throw new Error(
      `${JSON.stringify(config)} is missing at HEAD. Restore the tracked Oxlint config or correct --config.`,
    );
  }
  const empty = emptyTree();
  const after = loadNested(nestedConfigs(empty, head), loadHead, false);
  const changed = changedPaths(base, head);
  for (const [file, changes] of externalIgnores(base, head, changed)) {
    reportRegressions(file, changes, base, head);
  }
  // With no changes to configs, extends targets, or fragments, validating HEAD is sufficient.
  if (![...changed].some((file) => file.endsWith(".json") || file.endsWith(".jsonc"))) return;

  const loadBase = snapshot(base);
  const oldRoot = loadBase(config);
  const before = loadNested(nestedConfigs(empty, base), loadBase, true);
  if (oldRoot !== undefined) {
    reportRegressions(config, regressions(oldRoot, newRoot, "root"), base, head);
  }
  for (const directory of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const file = after.get(directory)?.file ?? before.get(directory)?.file;
    if (file === undefined || file === config) continue;
    const previous = applicableConfig(before, directory, oldRoot ?? newRoot);
    const current = applicableConfig(after, directory, newRoot);
    reportRegressions(file, regressions(previous, current, "nested"), base, head);
  }
}

try {
  main();
} catch (error) {
  const detail = error instanceof Error ? error.message : String(error);
  console.error(`${name}: ${detail.replaceAll(/\s+/gu, " ")} Run ${name} --help for options.`);
  process.exitCode = 2;
}
