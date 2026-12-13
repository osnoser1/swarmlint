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

const namespaces = new Set([
  "eslint",
  "import",
  "node",
  "oxc",
  "oxlint",
  "swarmready",
  "typescript",
  "unicorn",
]);
const supportedOptions = new Set([
  "reportUnusedDisableDirectives",
  "respectEslintDisableDirectives",
  "typeAware",
]);

export function expectsOxlint(id: string | undefined, scopes: string[]): boolean {
  return namespaces.has(id?.split("/")[0] ?? "") && !scopes.includes("project-specific");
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
  id: string | undefined,
  errors: string[],
): Fragment | undefined {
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

function parseFragment(value: unknown, id: string | undefined): Fragment | undefined {
  if (!record(value)) return undefined;
  const { rule, files, options } = value;
  if (Object.keys(value).some((key) => key !== "rule" && key !== "files" && key !== "options"))
    return undefined;
  if (files !== undefined && !validFiles(files)) return undefined;
  if (options !== undefined && !validOptions(options)) return undefined;
  if (id?.startsWith("oxlint/") === true) {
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
