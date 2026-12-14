import path from "node:path";

import { normalizeRuleId } from "../../packages/swarmready/src/rule-id.ts";
import { git } from "./git.ts";
import { array, object, parseJsonc } from "./io.ts";
import { scriptConfig, unresolvedSpread } from "./script-source.ts";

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
  const parsed = json ? parseJsonc(text, file) : script ? scriptConfig(file, text) : undefined;
  const data = object(parsed);
  if (basename === "package.json" && !Object.hasOwn(data, "eslintConfig")) return undefined;
  const config = basename === "package.json" ? object(data.eslintConfig) : data;
  const oxlint = basename.includes("oxlint");
  const sections = Array.isArray(parsed) ? parsed.map(object) : [config];
  const overrides = sections
    .flatMap((entry) => array(entry.overrides).map(object))
    .filter((entry) => !script || strings(entry.files).length > 0);
  const declarations = [
    ...sections.flatMap((section) => rules(section, strings(section.files), oxlint)),
    ...overrides.flatMap((entry) => rules(entry, strings(entry.files), oxlint)),
  ];
  const jsPlugins = [...sections, ...overrides].flatMap((section) =>
    array(section.jsPlugins).map((entry) => ({
      ...plugin(snapshot, file, entry),
      scope: strings(section.files),
    })),
  );
  const result: LintConfig = {
    path: file,
    rules: declarations,
    jsPlugins,
    extends: typeof config.extends === "string" ? [config.extends] : array(config.extends),
    categories: object(config.categories),
  };
  if (oxlint) {
    const options = object(config.options);
    const setting = options.reportUnusedDisableDirectives;
    if (setting !== undefined) {
      result.rules.push({ id: "oxlint/report-unused-disable-directives", setting, scope: [] });
    }
  }
  if (!json)
    result.action = containsUnresolvedSpread(parsed)
      ? "Inspect this config at the pinned commit: an array spread is unresolved."
      : "Inspect this config at the pinned commit for inherited or evaluated rules and options.";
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

function containsUnresolvedSpread(value: unknown): boolean {
  if (value === unresolvedSpread) return true;
  if (Array.isArray(value)) return value.some(containsUnresolvedSpread);
  return Object.values(object(value)).some(containsUnresolvedSpread);
}

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return array(value).flatMap((entry) =>
    typeof entry === "string" ? [entry] : entry === unresolvedSpread ? ["<unresolved>"] : [],
  );
}

function rules(config: Record<string, unknown>, scope: string[], oxlint: boolean): RuleSetting[] {
  return Object.entries(object(config.rules)).flatMap(([key, setting]) =>
    setting === undefined ? [] : [{ id: normalizeRule(key, oxlint), setting, scope }],
  );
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
      const names = Object.keys(
        object(object(scriptConfig(source, readBlob(snapshot, source))).rules),
      );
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
