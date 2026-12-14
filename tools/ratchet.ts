import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parseOptions, reportCliError, singleLine } from "./diagnostic.ts";
import { runCommand } from "./git.ts";

const usage = "node tools/ratchet.ts --base <ref> --rule <native-oxlint-rule>";
const oxlint = fileURLToPath(new URL("../node_modules/oxlint/bin/oxlint", import.meta.url));
const sourceExtension = /\.(?:[cm]?[jt]s|[jt]sx)$/u;

function git(args: string[], fix: string): string {
  const result = runCommand("git", args, process.cwd());
  if (result.status !== 0)
    throw new Error(`${result.stderr.trim() || "Git command failed"}. ${fix}`);
  return result.stdout;
}

function comparisonBase(base: string): string {
  const fetch = "Fetch the requested --base ref or correct --base, then rerun the ratchet.";
  if (git(["rev-parse", "--is-shallow-repository"], fetch).trim() === "true") {
    throw new Error("Shallow Git history. Run git fetch --unshallow, then rerun with --base.");
  }
  const commit = git(["rev-parse", "--verify", "--end-of-options", `${base}^{commit}`], fetch);
  return git(
    ["merge-base", commit.trim(), "HEAD"],
    "Use --base with a common ancestor of HEAD.",
  ).trim();
}

type Snapshot = Map<string, string>;

function changedSources(base: string): { before: Snapshot; after: Snapshot } {
  const before: Snapshot = new Map();
  const after: Snapshot = new Map();
  const fields = git(
    ["diff", "--raw", "-z", "--no-renames", "--no-abbrev", base, "HEAD", "--"],
    "Restore the Git objects for --base and HEAD, then rerun the ratchet.",
  ).split("\0");
  for (let index = 0; index + 1 < fields.length - 1; index += 2) {
    const [oldMode, newMode, oldBlob, newBlob] = fields[index]?.slice(1).split(" ") ?? [];
    const file = fields[index + 1];
    if (file === undefined || !sourceExtension.test(file)) continue;
    if (oldMode?.startsWith("100") === true && oldBlob !== undefined) before.set(file, oldBlob);
    if (newMode?.startsWith("100") === true && newBlob !== undefined) after.set(file, newBlob);
  }
  return { before, after };
}

interface Finding {
  filename: string;
  code: string;
  message: string;
  help?: string;
  labels: { span: { line: number } }[];
}

function scan(root: string, files: Snapshot, rule: string): Finding[] {
  if (files.size === 0) return [];
  mkdirSync(root);
  for (const [file, blob] of files) {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, git(["cat-file", "blob", blob], "Fetch missing Git blobs, then rerun."));
  }
  writeFileSync(path.join(root, ".oxlintrc.json"), "{}");
  const result = runCommand(
    process.execPath,
    [
      oxlint,
      "--config=.oxlintrc.json",
      "--disable-nested-config",
      "--no-ignore",
      "--threads=1",
      "--format=json",
      "-A",
      "all",
      `--deny=${rule}`,
      ".",
    ],
    root,
  );
  if (
    result.stderr.trim() !== "" ||
    ![0, 1].includes(result.status) ||
    result.stdout.trim() === ""
  ) {
    throw new Error(
      `${result.stderr.trim() || "Oxlint failed"}. Run pnpm install --frozen-lockfile and verify --rule names a native Oxlint rule.`,
    );
  }
  const report = JSON.parse(result.stdout) as { diagnostics: Finding[]; number_of_files: number };
  if (report.number_of_files !== files.size || report.diagnostics.some(({ code }) => !code)) {
    throw new Error(
      "Oxlint could not scan every changed source. Check for unsupported paths or syntax errors, then rerun.",
    );
  }
  return report.diagnostics;
}

function regressions(before: Finding[], after: Finding[]): string[] {
  const allowances = new Map<string, number>();
  const fingerprint = ({ filename, code, message }: Finding) =>
    JSON.stringify([filename, code, message]);
  for (const finding of before) {
    const key = fingerprint(finding);
    allowances.set(key, (allowances.get(key) ?? 0) + 1);
  }
  const byFile = new Map<string, { finding: Finding; count: number }>();
  for (const finding of after) {
    const key = fingerprint(finding);
    const remaining = allowances.get(key) ?? 0;
    if (remaining > 0) {
      allowances.set(key, remaining - 1);
      continue;
    }
    const previous = byFile.get(finding.filename);
    byFile.set(finding.filename, {
      finding: previous?.finding ?? finding,
      count: (previous?.count ?? 0) + 1,
    });
  }
  return [...byFile.keys()].sort().flatMap((file) => {
    const regression = byFile.get(file);
    if (regression === undefined) return [];
    const { finding, count } = regression;
    const fix = finding.help ?? `Refactor the changed code to satisfy ${finding.code}.`;
    return singleLine(
      `${file}:${finding.labels[0]?.span.line ?? 1}: swarmready-check(ratchet): ${count} added ${finding.code} finding(s); first: ${finding.message}. ${fix}`,
    );
  });
}

function main(): void {
  const { values } = parseOptions(
    { options: { base: { type: "string" }, rule: { type: "string" } } },
    usage,
  );
  if (
    values.base === undefined ||
    values.base === "" ||
    values.rule === undefined ||
    values.rule === ""
  )
    throw new Error(`Usage: ${usage}`);
  const { before, after } = changedSources(comparisonBase(values.base));
  if (after.size === 0) return;
  const temp = mkdtempSync(path.join(os.tmpdir(), "swarmready-ratchet-"));
  try {
    const diagnostics = regressions(
      scan(path.join(temp, "base"), before, values.rule),
      scan(path.join(temp, "head"), after, values.rule),
    );
    for (const line of diagnostics) console.error(line);
    if (diagnostics.length > 0) process.exitCode = 1;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    reportCliError("ratchet", error);
  }
}
