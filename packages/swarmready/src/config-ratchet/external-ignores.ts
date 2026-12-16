import { posix } from "node:path";

import { onlyRemovesIgnores, type Change } from "./compare.ts";
import { canonicalJson, object, parseObject } from "./config.ts";
import { readTreeBlob, treeEntries, type TreeEntry } from "./git.ts";

const manifest = "package.json";
const defaultIgnore = ".eslintignore";
const flag = /^--(ignore-path|ignore-pattern|no-ignore)(?:=(.*))?$/su;
const separator = /^[;&|()<>\n]$/u;

type Flags = { patterns: string[]; paths: Set<string>; noIgnore: Set<string | null> };

function patternChanges(base: string[], head: string[]) {
  const known = new Set(base);
  const added = new Set(head.filter((pattern) => !known.has(pattern)));
  const remaining = head.filter((pattern) => known.has(pattern));
  return { added, orderChanged: !onlyRemovesIgnores(base, remaining) };
}

function ignoreLines(entry: TreeEntry | undefined, path: string): string[] {
  const source = entry?.mode === "120000" ? "" : (readTreeBlob(entry, path) ?? "");
  return source
    .replace(/^\uFEFF/u, "")
    .split(/\r?\n/u)
    .map((line) => (line.endsWith("\\ ") ? line : line.trimEnd()))
    .filter((line) => line !== "" && !line.startsWith("#"));
}

function shellWord(token: string): string {
  return token.replaceAll(
    /'([^']*)'|"((?:\\[\s\S]|[^"\\])*)"|\\([\s\S])/gu,
    (_, single: string | undefined, double: string | undefined, escaped: string | undefined) =>
      single ?? double?.replaceAll(/\\([$\x60"\\])/gu, "$1") ?? escaped ?? "",
  );
}

// Read literal words without assigning them to individual shell commands.
function scriptWords(script: string): string[] {
  const source = script.replaceAll(/\\\r?\n/gu, "");
  const tokens =
    /#[^\r\n]*|[;&|()<>\n]|(?:'[^']*'|"(?:\\[\s\S]|[^"\\])*"|\\[\s\S]|[^\s;&|()<>'"\\])+/gu;
  return [...source.matchAll(tokens)]
    .filter(([token]) => !token.startsWith("#"))
    .map(([token]) => shellWord(token));
}

function invokesScript(words: string[], names: Set<string>): boolean {
  return words.some((word, index) => {
    const next = words[index + 1];
    if (next === undefined) return false;
    if (word === "npm") return next === "run" || next === "run-script";
    return word === "pnpm" && (next === "run" || names.has(next));
  });
}

function ignoreFlags(script: string, names: Set<string>): Flags {
  const flags: Flags = { patterns: [], paths: new Set(), noIgnore: new Set() };
  const words = scriptWords(script);
  if (!/\boxlint\b/u.test(script) && !invokesScript(words, names)) return flags;

  for (const [index, word] of words.entries()) {
    const [, kind, attached] = flag.exec(word) ?? [];
    if (kind === undefined) continue;
    if (kind === "no-ignore") {
      flags.noIgnore.add(attached ?? null);
      continue;
    }
    const value = attached ?? words[index + 1];
    if (value === undefined || (attached === undefined && separator.test(value))) continue;
    if (kind === "ignore-path") flags.paths.add(value.replace(/^(?:\.\/)+/u, ""));
    else flags.patterns.push(value);
  }
  return flags;
}

function lintScripts(entry: TreeEntry | undefined, strict: boolean): Map<string, Flags> {
  const result = new Map<string, Flags>();
  try {
    const source = readTreeBlob(entry, manifest);
    if (source === undefined) return result;
    const scripts = parseObject(source, manifest)["scripts"];
    if (!object(scripts)) return result;
    const names = new Set(Object.keys(scripts));
    for (const [name, script] of Object.entries(scripts)) {
      if (typeof script === "string") result.set(name, ignoreFlags(script, names));
    }
  } catch (error) {
    if (strict) throw error;
  }
  return result;
}

function difference<T>(values: Set<T> | undefined, other: Set<T> | undefined): T[] {
  return [...(values ?? [])].filter((value) => other?.has(value) !== true);
}

function flagChanges(before: Map<string, Flags>, after: Map<string, Flags>): Change[] {
  const changes: Change[] = [];
  for (const [name, current] of after) {
    const old = before.get(name);
    const previous = old?.patterns ?? [];
    const { added, orderChanged } = patternChanges(previous, current.patterns);
    for (const pattern of added) changes.push(["lint-ignore-pattern", name, pattern]);
    if (orderChanged) changes.push(["lint-ignore-order", name, previous, current.patterns]);
    for (const path of difference(current.paths, old?.paths)) {
      changes.push(["lint-ignore-path", name, path]);
    }
    for (const path of difference(old?.paths, current.paths)) {
      changes.push(["lint-ignore-path-removed", name, path]);
    }
    for (const value of difference(current.noIgnore, old?.noIgnore)) {
      changes.push(["lint-no-ignore", name, value]);
    }
    for (const value of difference(old?.noIgnore, current.noIgnore)) {
      changes.push(["lint-no-ignore-removed", name, value]);
    }
  }
  return changes;
}

function ignoreMatcher(scripts: Map<string, Flags>) {
  const names = new Set([defaultIgnore]);
  const literalPaths = new Set<string>();
  for (const { paths } of scripts.values()) {
    for (const path of paths) {
      if (/[$\x60*?[\x5c~]/u.test(path) || posix.isAbsolute(path)) continue;
      const file = posix.normalize(path);
      if (file === ".." || file.startsWith("../")) continue;
      if (path.includes("/")) literalPaths.add(file);
      else names.add(file);
    }
  }
  return (file: string) => names.has(posix.basename(file)) || literalPaths.has(file);
}

function changesByKey(changes: Change[]): Map<string, Change> {
  return new Map(changes.map((change) => [canonicalJson(change), change]));
}

export function* externalIgnores(
  base: string,
  head: string,
  changed: Set<string>,
): Generator<readonly [string, Map<string, Change>]> {
  if (changed.size === 0) return;
  const manifestChanged = changed.has(manifest);
  const headEntries = treeEntries(head, new Set([...changed, manifest]), true);
  const scripts = lintScripts(headEntries.get(manifest), manifestChanged);
  const isIgnoreFile = ignoreMatcher(scripts);
  for (const [file, entry] of headEntries) {
    if (entry.mode === "120000" && isIgnoreFile(file)) {
      throw new Error(
        JSON.stringify(file) +
          " is a symbolic link. Commit the ignore patterns directly at this path.",
      );
    }
  }

  const files = [...changed].filter(isIgnoreFile).sort();
  if (!manifestChanged && files.length === 0) return;
  const baseEntries = treeEntries(
    base,
    new Set(manifestChanged ? [...files, manifest] : files),
    false,
  );
  if (manifestChanged) {
    const changes = flagChanges(lintScripts(baseEntries.get(manifest), false), scripts);
    if (changes.length > 0) yield [manifest, changesByKey(changes)];
  }
  for (const file of files) {
    const previous = ignoreLines(baseEntries.get(file), file);
    const current = ignoreLines(headEntries.get(file), file);
    const { added, orderChanged } = patternChanges(previous, current);
    const changes: Change[] = [...added].map((pattern) => ["ignore-line", pattern]);
    if (orderChanged) changes.push(["ignore-line-order", previous, current]);
    if (changes.length > 0) yield [file, changesByKey(changes)];
  }
}
