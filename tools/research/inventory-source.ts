import path from "node:path";

import { normalizeRuleId } from "../../packages/swarmready/src/rule-id.ts";
import { git } from "./git.ts";
import { array, object, parseJsonc } from "./io.ts";

export interface RuleSetting {
  id: string;
  setting: unknown;
  scope: string[];
}

interface Plugin {
  entry: unknown;
  source?: string;
  rules: string[];
  action?: string;
}

export interface LintConfig {
  path: string;
  rules: RuleSetting[];
  jsPlugins: Plugin[];
  extends: unknown[];
  categories: Record<string, unknown>;
  action?: string;
}

interface Snapshot {
  repo: string;
  commit: string;
  files: Set<string>;
}

export function readBlob(snapshot: Snapshot, file: string): string {
  return git(snapshot.repo, "show", `${snapshot.commit}:${file}`);
}

export function lintConfig(snapshot: Snapshot, file: string, text: string): LintConfig | undefined {
  const basename = path.basename(file);
  const json =
    /\.jsonc?$/u.test(basename) ||
    (/^\.(?:es|ox)lintrc$/u.test(basename) && text.trimStart().startsWith("{"));
  const script = /\.[cm]?[jt]s$/u.test(basename);
  const data = json ? object(parseJsonc(text, file)) : {};
  if (basename === "package.json" && !Object.hasOwn(data, "eslintConfig")) return undefined;
  const config = basename === "package.json" ? object(data.eslintConfig) : data;
  const oxlint = basename.includes("oxlint");
  const overrides = array(config.overrides).map(object);
  const declarations = [
    ...rules(config, [], oxlint),
    ...overrides.flatMap((entry) => rules(entry, strings(entry.files), oxlint)),
  ];
  const jsPlugins = [config, ...overrides].flatMap((section) =>
    array(section.jsPlugins).map((entry) => ({
      ...plugin(snapshot, file, entry),
      scope: strings(section.files),
    })),
  );
  const result: LintConfig = {
    path: file,
    rules: script ? literalConfigs(file, text, oxlint) : declarations,
    jsPlugins: script ? literalPlugins(snapshot, file, text) : jsPlugins,
    extends: typeof config.extends === "string" ? [config.extends] : array(config.extends),
    categories: object(config.categories),
  };
  if (oxlint) {
    const options = script
      ? object(staticValue(propertyBlocks(text, "options", "{")[0] ?? [], file))
      : object(config.options);
    const setting = options.reportUnusedDisableDirectives;
    if (setting !== undefined) {
      result.rules.push({ id: "oxlint/report-unused-disable-directives", setting, scope: [] });
    }
  }
  if (!json)
    result.action =
      "Inspect this config at the pinned commit for inherited or evaluated rules and options.";
  if (basename.startsWith("biome.")) {
    result.rules = biomeRules(config);
    result.action = "Review Biome's inherited and recommended rules at the pinned commit.";
  }
  return result;
}

function biomeRules(config: Record<string, unknown>): RuleSetting[] {
  const linter = object(config.linter);
  if (linter.enabled === false) return [];
  return Object.entries(object(linter.rules)).flatMap(([group, entries]) =>
    Object.entries(object(entries)).map(([rule, setting]) => ({
      id: `biome/${group}/${rule}`,
      setting,
      scope: [],
    })),
  );
}

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return array(value).filter((entry) => typeof entry === "string");
}

function rules(config: Record<string, unknown>, scope: string[], oxlint: boolean): RuleSetting[] {
  return Object.entries(object(config.rules)).map(([key, setting]) => ({
    id: normalizeRule(key, oxlint),
    setting,
    scope,
  }));
}

function normalizeRule(id: string, oxlint: boolean): string {
  if (!id.includes("/")) return `eslint/${id}`;
  if (oxlint) return normalizeRuleId(id);
  if (id.startsWith("@typescript-eslint/")) return id.replace("@typescript-eslint/", "typescript/");
  return id;
}

export function enabled(setting: unknown): boolean {
  const level: unknown = Array.isArray(setting) ? setting[0] : (object(setting).level ?? setting);
  return level === "error" || level === "warn" || level === "deny" || level === 1 || level === 2;
}

function plugin(snapshot: Snapshot, file: string, entry: unknown): Plugin {
  const item = object(entry);
  const name = typeof entry === "string" ? entry : item.specifier;
  if (typeof name === "string" && name.startsWith(".")) {
    const local = path.posix.normalize(path.posix.join(path.posix.dirname(file), name));
    const source = [local, `${local}.js`, `${local}.mjs`, `${local}.ts`].find((candidate) =>
      snapshot.files.has(candidate),
    );
    if (source !== undefined) {
      const names = literalRules(readBlob(snapshot, source));
      if (names.length > 0) return { entry, source, rules: names };
      return {
        entry,
        source,
        rules: [],
        action: "Open the tracked plugin source and record its exported rule names.",
      };
    }
  }
  const alias = typeof item.name === "string" ? item.name : undefined;
  return {
    entry,
    rules: [],
    action: `Inspect ${alias ?? "the plugin"} at the pinned version to record its exported rule names.`,
  };
}

function scriptTokens(text: string): string[] {
  return [
    ...text.matchAll(
      /\/\/[^\r\n]*|\/\*[^]*?\*\/|"(?:[^"\\]|\\[^])*"|'(?:[^'\\]|\\[^])*'|`(?:[^`\\]|\\[^])*`|[\w$-]+|[^\s]/gu,
    ),
  ]
    .map(([token]) => token)
    .filter((token) => !token.startsWith("//") && !token.startsWith("/*"));
}

interface LiteralProperty {
  name: string;
  value: string[];
}

function literalRules(text: string): string[] {
  return propertyBlocks(text, "rules", "{").flatMap((tokens) =>
    properties(tokens).map(({ name }) => name),
  );
}

function literalConfigs(file: string, text: string, oxlint: boolean): RuleSetting[] {
  return propertyBlocks(text, "rules", "{").flatMap((tokens) =>
    properties(tokens).flatMap(({ name, value }) => {
      const setting = staticValue(value, file);
      return setting === undefined ? [] : [{ id: normalizeRule(name, oxlint), setting, scope: [] }];
    }),
  );
}

function literalPlugins(snapshot: Snapshot, file: string, text: string): Plugin[] {
  return propertyBlocks(text, "jsPlugins", "[").flatMap((tokens) =>
    array(staticValue(tokens, file)).map((entry) => plugin(snapshot, file, entry)),
  );
}

function propertyBlocks(text: string, property: string, opener: string): string[][] {
  const tokens = scriptTokens(text);
  return tokens.flatMap((token, index) =>
    unquote(token) === property && tokens[index + 1] === ":" && tokens[index + 2] === opener
      ? [expression(tokens, index + 2, true)]
      : [],
  );
}

function expression(tokens: string[], start: number, singleBlock = false): string[] {
  let nesting = 0;
  let end = start;
  for (const token of tokens.slice(start)) {
    if (nesting === 0 && [",", "}"].includes(token)) break;
    if (["{", "[", "("].includes(token)) nesting += 1;
    if (["}", "]", ")"].includes(token)) nesting -= 1;
    end += 1;
    if (singleBlock && nesting === 0) break;
  }
  return tokens.slice(start, end);
}

function properties(tokens: string[]): LiteralProperty[] {
  const result = [];
  let index = 1;
  while (index < tokens.length) {
    const key = tokens[index];
    if (key === "}") break;
    const hasValue = tokens[index + 1] === ":";
    if (key !== undefined && hasValue && /^(?:[\w$-]+|".*"|'.*')$/u.test(key)) {
      const value = expression(tokens, index + 2);
      result.push({ name: unquote(key), value });
      index += value.length + 3;
    } else {
      const remaining = expression(tokens, index);
      if (key !== undefined && remaining.length === 1 && /^[\w$]+$/u.test(key)) {
        result.push({ name: key, value: [] });
      }
      index += remaining.length + 1;
    }
  }
  return result;
}

function staticValue(tokens: string[], file: string): unknown {
  if (tokens.length === 0) return undefined;
  const json = tokens
    .map((token, index) => {
      if (token.startsWith("'")) return JSON.stringify(unquote(token).replaceAll("\\'", "'"));
      if (tokens[index + 1] === ":" && /^[\w$-]+$/u.test(token)) return JSON.stringify(token);
      return token;
    })
    .join("");
  try {
    return parseJsonc(json, file);
  } catch {
    // Computed expressions require manual inspection of the pinned config.
    return undefined;
  }
}

function unquote(token: string): string {
  return token.replace(/^(["'])(.*)\1$/u, "$2");
}
