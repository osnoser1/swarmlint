import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";

import { repositoryRoot } from "../git.ts";

export function inside(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export function privateOutput(out: string | undefined, target?: string): string | undefined {
  if (out === undefined) return undefined;
  const file = path.join(realpathSync(path.dirname(out)), path.basename(out));
  if (inside(realpathSync(repositoryRoot()), file)) {
    throw new Error(
      "Output is inside the swarmready checkout. Choose an --out file in your private research directory.",
    );
  }
  if (target !== undefined && inside(realpathSync(target), file)) {
    throw new Error("Output is inside the target repo. Choose an --out file outside it.");
  }
  return file;
}

export function object(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function parseJson(input: string, label: string): unknown {
  try {
    return JSON.parse(input) as unknown;
  } catch (error) {
    throw new Error(`Cannot read JSON from ${label}. Check its syntax and retry.`, {
      cause: error,
    });
  }
}

export function parseJsonc(input: string, label: string): unknown {
  const withoutComments = input.replaceAll(
    /"(?:[^"\\]|\\[^])*"|\/\/[^\r\n]*|\/\*[^]*?\*\//gu,
    (token) => (token.startsWith('"') ? token : " "),
  );
  const withoutTrailingCommas = withoutComments.replaceAll(
    /"(?:[^"\\]|\\[^])*"|,(?=\s*[}\]])/gu,
    (token) => (token === "," ? "" : token),
  );
  return parseJson(withoutTrailingCommas.replace(/^\uFEFF/u, ""), label);
}

export function readText(file: string): string {
  return readFileSync(file, "utf8");
}

export function listEntries(file: string): string[] {
  return readText(file)
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

export function printReport(value: unknown, markdown: string, out?: string): void {
  const json = `${JSON.stringify(value, null, 2)}\n`;
  if (out === undefined) {
    process.stdout.write(json);
    process.stderr.write(markdown);
  } else {
    writeFileSync(out, json, { flag: "wx" });
    process.stdout.write(markdown);
  }
}

export function cell(value: string): string {
  return value.replaceAll("|", "\\|").replaceAll("\n", " ");
}

export function runCli(main: () => void, usage: string): void {
  try {
    main();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`${message}\nCheck paths and options, then retry.\nUsage: ${usage}`);
    process.exitCode = 1;
  }
}

export function required(value: string | undefined, flag: string): string {
  if (value === undefined || value === "") {
    throw new Error(`Missing ${flag}. Supply ${flag} and its value.`);
  }
  return value;
}
