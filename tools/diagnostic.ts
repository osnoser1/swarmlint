import { parseArgs } from "node:util";
import type { ParseArgsConfig } from "node:util";

export function diagnostic(
  location: { pathname: string; line: number },
  check: "schema" | "privacy" | "presets",
  problem: string,
  fix: string,
): string {
  return `${location.pathname}:${location.line}: swarmready-check(${check}): ${problem}. ${fix}`;
}

interface Report {
  check: string;
  severity: "ok" | "error" | "skipped";
  problem?: string;
  next?: string;
  details?: string[];
  truncated?: number;
  log?: string;
}

export function printReport(report: Report, json: boolean): void {
  if (json) {
    console.log(JSON.stringify(report));
    return;
  }
  const { check, problem, next, details = [], truncated = 0, log } = report;
  if (problem !== undefined) console.error(`swarmready-check(${check}): ${singleLine(problem)}`);
  for (const detail of details) console.error(detail);
  if (truncated > 0) {
    const hint = log === undefined ? "rerun with --full" : `full output: ${log}`;
    const omitted = log === undefined ? "more" : "earlier lines omitted";
    console.error(`… ${truncated} ${omitted} (${hint})`);
  }
  if (next !== undefined) console.error(`Next: ${next}`);
}

export function parseOptions<T extends ParseArgsConfig>(
  config: T,
  usage: string,
): ReturnType<typeof parseArgs<T>> {
  try {
    return parseArgs(config);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${message.replaceAll(/\s+/gu, " ")}. Usage: ${usage}`);
  }
}

export function reportCliError(check: string, error: unknown): void {
  printReport(
    { check, severity: "error", problem: error instanceof Error ? error.message : String(error) },
    process.argv.includes("--json"),
  );
  process.exitCode = 2;
}

export function singleLine(message: string): string {
  return message.replaceAll("\r", "\\r").replaceAll("\n", "\\n");
}
