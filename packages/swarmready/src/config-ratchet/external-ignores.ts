import { posix } from "node:path";

import { onlyRemovesIgnores, type Change } from "./compare.ts";
import { canonicalJson, object, parseObject } from "./config.ts";
import { readBlob } from "./git.ts";

const manifest = "package.json";
const defaultIgnore = ".eslintignore";
const flag = /^--ignore-(path|pattern)(?:=(.*))?$/su;

type Invocation = { patterns: string[]; path?: string };

function patternChanges(base: string[], head: string[]) {
  const known = new Set(base);
  const added = new Set(head.filter((pattern) => !known.has(pattern)));
  const remaining = head.filter((pattern) => known.has(pattern));
  return { added, orderChanged: !onlyRemovesIgnores(base, remaining) };
}

function ignoreLines(commit: string, path: string): string[] {
  return (readBlob(commit, path) ?? "")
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

// Read literal arguments from simple, shell-separated commands without running the script.
function scriptInvocations(script: string): Invocation[] {
  const invocations: Invocation[] = [];
  let words: string[] = [];
  const source = script.replaceAll(/\\\r?\n/gu, "");
  const tokens =
    /#[^\r\n]*|[;&|()\n]|(?:'[^']*'|"(?:\\[\s\S]|[^"\\])*"|\\[\s\S]|[^\s;&|()'"\\])+/gu;
  for (const [token] of source.matchAll(tokens)) {
    if (token.startsWith("#")) continue;
    if (/^[;&|()\n]$/u.test(token)) {
      recordOxlint(words, invocations);
      words = [];
    } else {
      words.push(shellWord(token));
    }
  }
  recordOxlint(words, invocations);
  return invocations;
}

function recordOxlint(words: string[], invocations: Invocation[]): void {
  let index = 0;
  while (/^[A-Za-z_]\w*=/u.test(words[index] ?? "")) index++;
  const command = words[index];
  if (command === "npx" || command === "bunx") {
    index++;
    if (words[index] === "--no-install" || words[index] === "--yes") index++;
  } else if (command === "pnpm" || command === "npm" || command === "yarn" || command === "bun") {
    index++;
    if (words[index] === "exec" || words[index] === "x") index++;
  }
  if (words[index] === "--") index++;
  if (posix.basename(words[index] ?? "") !== "oxlint") return;

  const invocation: Invocation = { patterns: [] };
  for (index++; index < words.length && words[index] !== "--"; index++) {
    const [, kind, attached] = flag.exec(words[index] ?? "") ?? [];
    if (kind === undefined) continue;
    const value = attached ?? words[++index];
    if (value === undefined) break;
    if (kind === "path") invocation.path = value.replace(/^(?:\.\/)+/u, "");
    else invocation.patterns.push(value);
  }
  invocations.push(invocation);
}

function lintScripts(commit: string): Map<string, Invocation[]> {
  const source = readBlob(commit, manifest);
  const result = new Map<string, Invocation[]>();
  if (source === undefined) return result;
  const scripts = parseObject(source, manifest)["scripts"];
  if (!object(scripts)) return result;
  for (const [name, script] of Object.entries(scripts)) {
    if (typeof script === "string") result.set(name, scriptInvocations(script));
  }
  return result;
}

function flagChanges(
  before: Map<string, Invocation[]>,
  after: Map<string, Invocation[]>,
): Change[] {
  const changes: Change[] = [];
  for (const [name, invocations] of after) {
    for (const [index, current] of invocations.entries()) {
      const old = before.get(name)?.[index];
      const previous = old?.patterns ?? [];
      const { added, orderChanged } = patternChanges(previous, current.patterns);
      const invocation = index + 1;
      for (const pattern of added) changes.push(["lint-ignore-pattern", name, invocation, pattern]);
      if (orderChanged) {
        changes.push(["lint-ignore-order", name, invocation, previous, current.patterns]);
      }
      if (current.path !== undefined && current.path !== old?.path) {
        changes.push(["lint-ignore-path", name, invocation, current.path]);
      }
    }
  }
  return changes;
}

function trackedIgnorePaths(scripts: Map<string, Invocation[]>): Set<string> {
  const files = new Set([defaultIgnore]);
  for (const invocations of scripts.values()) {
    for (const { path } of invocations) {
      if (path === undefined || /[$\x60*?[\x5c~]/u.test(path) || posix.isAbsolute(path)) continue;
      const file = posix.normalize(path);
      if (file !== ".." && !file.startsWith("../")) files.add(file);
    }
  }
  return files;
}

export function* externalIgnores(
  base: string,
  head: string,
  changed: Set<string>,
): Generator<readonly [string, Map<string, Change>]> {
  if (changed.size === 0) return;
  const scripts = lintScripts(head);
  if (changed.has(manifest)) {
    const changes = flagChanges(lintScripts(base), scripts);
    if (changes.length > 0) {
      yield [manifest, new Map(changes.map((change) => [canonicalJson(change), change]))] as const;
    }
  }
  for (const file of trackedIgnorePaths(scripts)) {
    if (!changed.has(file)) continue;
    const previous = ignoreLines(base, file);
    const current = ignoreLines(head, file);
    const { added, orderChanged } = patternChanges(previous, current);
    const changes: Change[] = [...added].map((pattern) => ["ignore-line", pattern]);
    if (orderChanged) changes.push(["ignore-line-order", previous, current]);
    if (changes.length > 0) {
      yield [file, new Map(changes.map((change) => [canonicalJson(change), change]))] as const;
    }
  }
}
