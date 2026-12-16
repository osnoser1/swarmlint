import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { normalizeRuleId } from "../../packages/swarmready/src/rule-id.ts";
import type { CommandResult } from "../git.ts";
import { array, object, parseJson, parseJsonc, readText } from "./io.ts";

export type Runner = (command: string, args: string[], cwd: string) => CommandResult;

interface Candidate {
  id: string;
  options?: Record<string, unknown>;
  disabled?: boolean;
}

interface MeasureValue {
  file: string;
  line: number | null;
  column: number | null;
  value: number;
  message: string;
  action: string;
}

export interface RuleMeasurement extends Candidate {
  count: number;
  files: Record<string, number>;
  values?: MeasureValue[];
  timings?: { output?: string; action?: string };
}

const metricPatterns = new Map([
  ["eslint/complexity", /has a complexity of (\d+)/u],
  ["eslint/max-statements", /too many statements \((\d+)\)/u],
  ["eslint/max-lines-per-function", /too many lines \((\d+)\)/u],
  ["eslint/max-depth", /nested too deeply \((\d+)\)/u],
  ["eslint/max-params", /too many parameters \((\d+)\)/u],
]);

export function parseCandidate(entry: string, file: string, perFunction: boolean): Candidate {
  const [name, raw] = splitEntry(entry);
  const id = normalizeRuleId(name);
  if (!/^(?:@?[\w.-]+\/)*[\w.-]+$/u.test(name)) {
    throw new Error(`Invalid candidate ${name}. Use an Oxlint rule ID in ${file}.`);
  }
  const options = raw === undefined ? undefined : parseJson(raw, entry);
  if (options !== undefined && object(options) !== options) {
    throw new Error(`Invalid options for ${id}. Use a JSON object in ${file}.`);
  }
  if (perFunction && !metricPatterns.has(id)) {
    throw new Error(
      `No function metric for ${id}. Use a supported eslint/ metric or omit --per-function.`,
    );
  }
  if (perFunction) return { id, options: { ...object(options), max: 1 } };
  return options === undefined ? { id } : { id, options: object(options) };
}

export function splitEntry(entry: string): [string, string | undefined] {
  const index = entry.search(/\s/u);
  return index < 0 ? [entry, undefined] : [entry.slice(0, index), entry.slice(index).trim()];
}

export function isScriptConfig(file: string): boolean {
  return /\.[cm]?[jt]s$/iu.test(file);
}

export function ruleConfig(file: string): (candidate: Candidate) => string {
  if (isScriptConfig(file)) {
    const base = JSON.stringify(pathToFileURL(file).href);
    const helper = JSON.stringify(import.meta.url);
    return (candidate) =>
      `import base from ${base};\nimport { withCandidateRule } from ${helper};\nexport default withCandidateRule(base, ${JSON.stringify(candidate)});\n`;
  }
  const raw = readRuleConfig(file);
  return (candidate) => JSON.stringify(withCandidateRule(raw, candidate));
}

export function readRuleConfig(file: string): Record<string, unknown> {
  const raw = parseJsonc(readText(file), file);
  if (object(raw) !== raw) {
    throw new Error(`Invalid base config ${file}. Use a JSON or JSONC object.`);
  }
  return object(raw);
}

export function withCandidateRule(raw: unknown, candidate: Candidate): Record<string, unknown> {
  const base = object(raw);
  if (base !== raw) throw new Error("Export an Oxlint configuration object as default.");
  const rules = Object.fromEntries(
    Object.entries(object(base.rules)).filter(
      ([id]) => eslintAlias(id) !== eslintAlias(candidate.id),
    ),
  );
  rules[candidate.id] = setting(candidate);
  return { ...base, rules };
}

export function eslintAlias(id: string): string {
  return normalizeRuleId(id).replace(/^eslint\//u, "");
}

export function measureRule(
  candidate: Candidate,
  settings: { config: string; contents: string; perFunction: boolean; timings: boolean },
  run: Runner,
): RuleMeasurement {
  const cwd = path.dirname(settings.config);
  const extension = isScriptConfig(settings.config) ? "mjs" : "json";
  const config = `.swarmready-oxlint-${randomUUID()}.${extension}`;
  const temporary = path.join(cwd, config);
  writeFileSync(temporary, settings.contents);
  try {
    const args = ["-c", config];
    const result = run("oxlint", [...args, "-f", "json", "."], cwd);
    const measurement = countDiagnostics(candidate, result, settings.perFunction);
    if (settings.timings) measurement.timings = captureTimings(args, cwd, run);
    return measurement;
  } finally {
    rmSync(temporary);
  }
}

function setting(candidate: Candidate): string | unknown[] {
  if (candidate.disabled === true) return "off";
  return candidate.options === undefined ? "error" : ["error", candidate.options];
}

function countDiagnostics(
  candidate: Candidate,
  result: CommandResult,
  perFunction: boolean,
): RuleMeasurement {
  const output = lintOutput(result, candidate.id);
  const mine = output.diagnostics.map(object).filter((entry) => matches(entry.code, candidate.id));
  const files = new Map<string, number>();
  for (const entry of mine) {
    const file = filename(entry);
    files.set(file, (files.get(file) ?? 0) + 1);
  }
  const measurement: RuleMeasurement = {
    ...candidate,
    count: mine.length,
    files: Object.fromEntries(files),
  };
  if (perFunction) measurement.values = mine.map((entry) => metric(entry, candidate.id));
  return measurement;
}

export function lintOutput(
  result: CommandResult,
  rule: string,
): { diagnostics: unknown[]; files: unknown; rules: unknown } {
  if (![0, 1].includes(result.status) || !result.stdout.trimStart().startsWith("{")) {
    throw new Error(
      `Oxlint failed for ${rule}. ${commandDetails(result)} Check the base config and rule with oxlint --rules.`,
    );
  }
  const output = object(parseJson(result.stdout, `Oxlint output for ${rule}`));
  if (!Array.isArray(output.diagnostics)) {
    throw new Error(
      `Oxlint omitted diagnostics for ${rule}. Verify that your version supports -f json.`,
    );
  }
  return {
    diagnostics: output.diagnostics,
    files: output.number_of_files,
    rules: output.number_of_rules,
  };
}

function matches(code: unknown, id: string): boolean {
  if (typeof code !== "string") return false;
  const normalized = normalizeRuleId(code.replace(/^(.+)\(([^()]+)\)$/u, "$1/$2"));
  if (normalized === id) return true;
  return !id.includes("/") && normalized.slice(normalized.lastIndexOf("/") + 1) === id;
}

function filename(entry: Record<string, unknown>): string {
  if (typeof entry.filename === "string") return entry.filename;
  throw new Error("Oxlint did not report a filename. Verify that your version supports -f json.");
}

function metric(entry: Record<string, unknown>, id: string): MeasureValue {
  const message = typeof entry.message === "string" ? entry.message : "";
  const value = metricPatterns.get(id)?.exec(message)?.[1];
  if (value === undefined) {
    throw new Error(
      `Cannot extract the ${id} value from ${message}. Run without --per-function or update the metric pattern.`,
    );
  }
  const span = object(object(array(entry.labels)[0]).span);
  return {
    file: filename(entry),
    line: typeof span.line === "number" ? span.line : null,
    column: typeof span.column === "number" ? span.column : null,
    value: Number(value),
    message,
    action: "Compare this value with your proposed threshold.",
  };
}

function captureTimings(
  args: string[],
  cwd: string,
  run: Runner,
): NonNullable<RuleMeasurement["timings"]> {
  const result = run("oxlint", [...args, "--debug", "timings", "-f", "default", "."], cwd);
  const report = `${result.stdout}\n${result.stderr}`.trim();
  if ([0, 1].includes(result.status) && report !== "") return { output: report };
  return {
    action: "Timing output unavailable. Run oxlint --debug timings --help to check support.",
  };
}

export function commandDetails(result: CommandResult): string {
  return (result.stderr.trim() || result.stdout.trim()).slice(0, 2000);
}
