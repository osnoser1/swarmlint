import { readFileSync } from "node:fs";
import { posix, win32 } from "node:path";

import { parse, type ParseError } from "jsonc-parser";

import { normalizePluginName, normalizeRuleId } from "../rule-id.ts";
import { readBlob } from "./git.ts";

type JsonObject = Record<string, unknown>;
export type Severity = "off" | "warn" | "error";
type Rule = { severity: Severity; options: unknown[] };
export type Rules = Map<string, Rule>;
export type Override = {
  files: string[];
  excludeFiles: string[];
  rules: Rules;
  plugins: Set<string>;
};
export type Config = {
  rules: Rules;
  overrides: Override[];
  ignorePatterns: string[];
  plugins: Set<string>;
  typeOptions: Partial<Record<TypeOption, boolean>>;
};
export type TypeOption = "typeAware" | "typeCheck";

// Oxlint 1.97 always enables ESLint core, even with an explicit empty plugin list.
const defaultPlugins = ["unicorn", "typescript", "oxc"];

export function object(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key: string, entry: unknown) => {
    if (!object(entry)) return entry;
    return Object.fromEntries(
      Object.keys(entry)
        .sort()
        .map((key) => [key, entry[key]]),
    );
  });
}

export function parseObject(source: string, location: string): JsonObject {
  const errors: ParseError[] = [];
  const value: unknown = parse(source.replace(/^\uFEFF/u, ""), errors, {
    allowTrailingComma: true,
  });
  if (errors.length !== 0 || !object(value)) {
    throw new Error(
      `${JSON.stringify(location)}: invalid JSON object. Fix the JSON or restore a valid config before retrying.`,
    );
  }
  return value;
}

export function repositoryPath(file: string): string {
  const path = posix.normalize(file);
  if (
    posix.isAbsolute(file) ||
    win32.isAbsolute(file) ||
    file.includes("\\") ||
    path === ".." ||
    path.startsWith("../") ||
    (!path.endsWith(".json") && !path.endsWith(".jsonc"))
  ) {
    throw new Error(
      `${JSON.stringify(file)} must be a repository-relative .json or .jsonc path. Use a tracked config inside the checkout.`,
    );
  }
  return path;
}

function list(value: unknown, field: string): unknown[] {
  if (value === undefined) return [];
  if (Array.isArray(value)) return value;
  throw new Error(`${field} must be an array.`);
}

function strings(value: unknown, field: string): string[] {
  const entries = list(value, field);
  if (entries.every((item): item is string => typeof item === "string")) return entries;
  throw new Error(`${field} must contain only strings.`);
}

const severities = new Map<unknown, Severity>([
  ["off", "off"],
  ["allow", "off"],
  [0, "off"],
  ["warn", "warn"],
  [1, "warn"],
  ["error", "error"],
  ["deny", "error"],
  [2, "error"],
]);

export function ruleId(name: string): string {
  const id = normalizeRuleId(name);
  return id.includes("/") ? id : `eslint/${id}`;
}

function plugins(value: unknown, field: string, defaults: string[] = []): Set<string> {
  const names = value === undefined ? defaults : strings(value, field);
  return new Set(names.map(normalizePluginName).filter((name) => name !== "eslint"));
}

function rules(value: unknown): Rules {
  if (value === undefined) return new Map();
  if (!object(value)) throw new Error("rules must be a JSON object.");
  const result: Rules = new Map();
  for (const [name, entry] of Object.entries(value)) {
    const id = ruleId(name);
    const severity = severities.get(Array.isArray(entry) ? entry[0] : entry);
    if (severity === undefined)
      throw new Error(`rules[${JSON.stringify(name)}] has an invalid severity.`);
    if (result.has(id))
      throw new Error(
        `rules contains multiple spellings of ${JSON.stringify(id)}. Keep one spelling.`,
      );
    result.set(id, { severity, options: Array.isArray(entry) ? entry.slice(1) : [] });
  }
  return result;
}

function typeOptions(value: unknown): Config["typeOptions"] {
  if (value === undefined) return {};
  if (!object(value)) throw new Error("options must be a JSON object.");
  const result: Config["typeOptions"] = {};
  for (const key of ["typeAware", "typeCheck"] as const) {
    const setting = value[key];
    if (setting === undefined) continue;
    if (typeof setting !== "boolean") throw new Error(`options.${key} must be a boolean.`);
    result[key] = setting;
  }
  return result;
}

function overrides(value: unknown): Override[] {
  return list(value, "overrides").flatMap((entry) => {
    if (!object(entry)) throw new Error("overrides must contain only JSON objects.");
    const files = new Set(strings(entry.files, "overrides.files"));
    const excludeFiles = [...new Set(strings(entry.excludeFiles, "overrides.excludeFiles"))].sort();
    const scoped = rules(entry.rules);
    const enabled = plugins(entry.plugins, "overrides.plugins");
    return [...files].map((file) => ({
      files: [file],
      excludeFiles,
      rules: scoped,
      plugins: enabled,
    }));
  });
}

function bundledPreset(file: string): string | undefined {
  const match =
    /(?:^|\/)node_modules\/@swarm-ax\/swarmready\/presets\/(base|node-cli)\.json$/u.exec(file);
  return match === null
    ? undefined
    : readFileSync(new URL(`../../presets/${match[1]}.json`, import.meta.url), "utf8");
}

export function loadConfig(
  commit: string,
  root: string,
  source: string,
  cache: Map<string, Config>,
): Config {
  const active = new Set<string>();

  function load(file: string, contents?: string): Config {
    const cached = cache.get(file);
    if (cached !== undefined) return cached;
    const location = `${commit.slice(0, 12)}:${file}`;
    if (active.has(file)) {
      throw new Error(`${JSON.stringify(location)}: circular extends. Remove the cycle and rerun.`);
    }
    const text = contents ?? readBlob(commit, file) ?? bundledPreset(file);
    if (text === undefined) {
      throw new Error(
        `${JSON.stringify(location)}: missing extends target. Restore the tracked JSON file or use a bundled swarmready preset.`,
      );
    }
    active.add(file);
    const value = parseObject(text, location);
    let local: Config;
    let parents: string[];
    try {
      local = {
        rules: rules(value.rules),
        overrides: overrides(value.overrides),
        ignorePatterns: strings(value.ignorePatterns, "ignorePatterns"),
        plugins: plugins(value.plugins, "plugins", defaultPlugins),
        typeOptions: typeOptions(value.options),
      };
      parents = strings(value.extends, "extends").map((parent) =>
        repositoryPath(
          posix.isAbsolute(parent) || win32.isAbsolute(parent)
            ? parent
            : posix.join(posix.dirname(file), parent),
        ),
      );
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`${JSON.stringify(location)}: ${detail} Fix the config and rerun.`, {
        cause: error,
      });
    }
    const inherited = parents.map((parent) => load(parent));
    const layers = [...inherited, local];
    const merged: Config = {
      rules: new Map(layers.flatMap((layer) => [...layer.rules])),
      overrides: layers.flatMap((layer) => layer.overrides),
      ignorePatterns: local.ignorePatterns,
      plugins: new Set(layers.flatMap((layer) => [...layer.plugins])),
      typeOptions: layers.reduce<Config["typeOptions"]>(
        (options, layer) => ({ ...options, ...layer.typeOptions }),
        {},
      ),
    };
    cache.set(file, merged);
    active.delete(file);
    return merged;
  }

  return load(root, source);
}
