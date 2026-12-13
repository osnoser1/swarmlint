import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";

import { normalizeRuleId } from "../../packages/swarmready/src/rule-id.ts";
import type { CommandResult } from "../git.ts";
import { array, listEntries, object, parseJson, parseJsonc, readText } from "./io.ts";

export type Runner = (command: string, args: string[], cwd: string) => CommandResult;

interface Candidate {
  id: string;
  options?: Record<string, unknown>;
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

export function candidates(file: string, perFunction: boolean): Candidate[] {
  return listEntries(file).map((entry) => {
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
  });
}

export function splitEntry(entry: string): [string, string | undefined] {
  const index = entry.search(/\s/u);
  return index < 0 ? [entry, undefined] : [entry.slice(0, index), entry.slice(index).trim()];
}

interface RuleRun {
  config: string;
  cwd: string;
  perFunction: boolean;
  timings: boolean;
}

export function measureRules(
  entries: Candidate[],
  settings: RuleRun,
  run: Runner,
): RuleMeasurement[] {
  const raw = parseJsonc(readText(settings.config), settings.config);
  const base = object(raw);
  if (base !== raw) {
    throw new Error(`Invalid base config ${settings.config}. Use a JSON or JSONC object.`);
  }
  const config = `.swarmready-oxlint-${randomUUID()}.json`;
  return entries.map((candidate) => {
    const rules = Object.fromEntries(
      Object.entries(object(base.rules)).filter(([id]) => normalizeRuleId(id) !== candidate.id),
    );
    rules[candidate.id] = setting(candidate);
    writeFileSync(`${settings.cwd}/${config}`, JSON.stringify({ ...base, rules }));
    const args = ["-c", config];
    const result = run("oxlint", [...args, "-f", "json", "."], settings.cwd);
    const measurement = countDiagnostics(candidate, result, settings.perFunction);
    if (settings.timings) measurement.timings = captureTimings(args, settings.cwd, run);
    return measurement;
  });
}

function setting(candidate: Candidate): string | unknown[] {
  return candidate.options === undefined ? "error" : ["error", candidate.options];
}

function countDiagnostics(
  candidate: Candidate,
  result: CommandResult,
  perFunction: boolean,
): RuleMeasurement {
  if (![0, 1].includes(result.status) || !result.stdout.trimStart().startsWith("{")) {
    throw new Error(
      `Oxlint failed for ${candidate.id}. ${commandDetails(result)} Check the base config and rule with oxlint --rules.`,
    );
  }
  const output = object(parseJson(result.stdout, `Oxlint output for ${candidate.id}`));
  if (!Array.isArray(output.diagnostics)) {
    throw new Error(
      `Oxlint omitted diagnostics for ${candidate.id}. Verify that your version supports -f json.`,
    );
  }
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
  const section = report.match(/^Rule timings:.*[^]*/mu)?.[0];
  if ([0, 1].includes(result.status) && section !== undefined) return { output: section };
  return {
    action: "Timing output unavailable. Run oxlint --debug timings --help to check support.",
  };
}

export function commandDetails(result: CommandResult): string {
  return (result.stderr.trim() || result.stdout.trim()).slice(0, 2000);
}
