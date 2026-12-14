import { readFileSync } from "node:fs";

import { diagnostic } from "../diagnostic.ts";

type Setting = string | unknown[];

interface Fragment {
  rule?: Setting;
  files?: string[];
  options?: Record<string, unknown>;
}

interface Location {
  pathname: string;
  line: number;
}

let namespaces: Set<string> | undefined;
const supportedOptions = new Set([
  "reportUnusedDisableDirectives",
  "respectEslintDisableDirectives",
  "typeAware",
  "typeCheck",
]);

function knownOxlintNamespace(namespace: string): boolean {
  if (namespace === "oxlint" || namespace === "swarmready") return true;
  namespaces ??= nativeNamespaces();
  return namespaces.has(namespace);
}

function nativeNamespaces(): Set<string> {
  // The config schema uses names accepted by presets, e.g. jsx-a11y for the jsx_a11y rule scope.
  const fix = "Run pnpm install --frozen-lockfile and inspect oxlint/configuration_schema.json.";
  let plugins: unknown;
  try {
    const file = new URL("configuration_schema.json", import.meta.resolve("oxlint/package.json"));
    const schema = JSON.parse(readFileSync(file, "utf8")) as {
      definitions?: { LintPluginOptionsSchema?: { enum?: unknown } };
    };
    plugins = schema.definitions?.LintPluginOptionsSchema?.enum;
  } catch (error) {
    throw new Error(`Could not load the installed Oxlint configuration schema. ${fix}`, {
      cause: error,
    });
  }
  if (
    !Array.isArray(plugins) ||
    plugins.length === 0 ||
    !plugins.every((plugin: unknown): plugin is string => typeof plugin === "string")
  )
    throw new Error(`The Oxlint configuration schema is missing its plugin enum. ${fix}`);
  return new Set(plugins);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validSetting(value: unknown): value is Setting {
  const level: unknown = Array.isArray(value) ? value[0] : value;
  return level === "warn" || level === "error";
}

function validOptions(value: unknown): value is Record<string, unknown> {
  return (
    record(value) &&
    Object.entries(value).every(
      ([key, option]) =>
        supportedOptions.has(key) &&
        (key === "reportUnusedDisableDirectives"
          ? validSetting(option) && typeof option === "string"
          : typeof option === "boolean"),
    )
  );
}

function validFiles(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((file: unknown) => typeof file === "string" && file.trim().length > 0)
  );
}

export function readOxlint(
  body: string[],
  location: Location,
  id: string,
  errors: string[],
): Fragment | undefined {
  const namespace = id.slice(0, id.indexOf("/"));
  if (!knownOxlintNamespace(namespace)) {
    errors.push(
      diagnostic(
        location,
        "schema",
        `unknown Oxlint namespace ${namespace}`,
        "Move the file and update id to use a plugin from LintPluginOptionsSchema in node_modules/oxlint/configuration_schema.json.",
      ),
    );
    return undefined;
  }
  const start = body.indexOf("```json oxlint");
  const end = body.indexOf("```", start + 1);
  if (start >= 0 && end >= 0 && !body.slice(end + 1).includes("```json oxlint")) {
    try {
      const parsed: unknown = JSON.parse(body.slice(start + 1, end).join("\n"));
      const fragment = parseFragment(parsed, id);
      if (fragment !== undefined) return fragment;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  errors.push(
    diagnostic(
      location,
      "schema",
      "missing or invalid Oxlint preset configuration",
      "Add one fenced json oxlint block under ## Configuration with a rule setting or Oxlint options. Use files to scope a rule to globs.",
    ),
  );
  return undefined;
}

function parseFragment(value: unknown, id: string): Fragment | undefined {
  if (!record(value)) return undefined;
  const { rule, files, options } = value;
  if (Object.keys(value).some((key) => key !== "rule" && key !== "files" && key !== "options"))
    return undefined;
  if (files !== undefined && !validFiles(files)) return undefined;
  if (options !== undefined && !validOptions(options)) return undefined;
  if (id.startsWith("oxlint/")) {
    return rule === undefined &&
      files === undefined &&
      options !== undefined &&
      Object.keys(options).length > 0
      ? { options }
      : undefined;
  }
  if (!validSetting(rule)) return undefined;
  return {
    rule,
    ...(files === undefined ? {} : { files }),
    ...(options === undefined ? {} : { options }),
  };
}
