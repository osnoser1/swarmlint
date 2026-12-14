import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parseOptions, reportCliError, singleLine } from "./diagnostic.ts";
import { killActiveCommandGroups, runCommand, runCommandAsync } from "./git.ts";

const usage = "node tools/ratchet.ts --base <ref> --rule <native-oxlint-rule>";
const oxlint = fileURLToPath(new URL("../node_modules/oxlint/bin/oxlint", import.meta.url));
const suppressionPlugin = fileURLToPath(new URL("./ratchet-suppressions.ts", import.meta.url));
// Blobs over 8 MiB are not loaded or passed to Oxlint.
const maxBlobBytes = 8 * 1024 * 1024;
const defaultOxlintTimeout = 10_000;
const timeoutOverride = process.env["SWARMREADY_OXLINT_TIMEOUT_MS"];
const parsedTimeout = timeoutOverride === undefined ? Number.NaN : Number(timeoutOverride);
const oxlintTimeout =
  timeoutOverride !== undefined &&
  /^[1-9]\d*$/u.test(timeoutOverride) &&
  Number.isSafeInteger(parsedTimeout) &&
  parsedTimeout <= 2_147_483_647
    ? parsedTimeout
    : defaultOxlintTimeout;
const sourceExtension = /\.(?:[cm]?[jt]s|[jt]sx|vue|svelte|astro)$/u;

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

const plugins = ["unicorn", "typescript", "oxc"];
const scanOptions = [
  "--config=.oxlintrc.json",
  "--disable-nested-config",
  "--no-ignore",
  "--no-error-on-unmatched-pattern",
  "--threads=1",
];

async function runOxlint(args: string[], root: string, phase: string) {
  const result = await runCommandAsync(process.execPath, [oxlint, ...args], root, oxlintTimeout);
  if (result.timedOut)
    throw new Error(
      `Oxlint timed out during ${phase}. Check Oxlint and the source files, then rerun the ratchet.`,
    );
  return result;
}

async function validateRule(rule: string, root: string): Promise<string> {
  const result = await runOxlint(
    ["--rules", "--format=json", "--threads=1"],
    root,
    "native rule discovery",
  );
  if (result.status !== 0) {
    throw new Error(
      "Could not list native rules. Run pnpm install --frozen-lockfile and rerun oxlint --rules.",
    );
  }
  const rules = JSON.parse(result.stdout) as { scope: string; value: string }[];
  const match = rules.find(
    ({ scope, value }) =>
      (scope === "eslint" || plugins.includes(scope)) &&
      (rule === value || rule === `${scope}/${value}`),
  );
  if (match !== undefined && (await probeRule(rule, root))) return `${match.scope}/${match.value}`;
  throw new Error(
    `--rule ${JSON.stringify(rule)} is not an active native rule for this scan. Run oxlint --rules and choose a file-local rule from eslint, ${plugins.join(", ")}.`,
  );
}

async function probeRule(rule: string, root: string): Promise<boolean> {
  writeFileSync(path.join(root, ".oxlintrc.json"), JSON.stringify({ plugins }));
  writeFileSync(path.join(root, "probe.ts"), "export {};\n");
  const result = await runOxlint(
    [...scanOptions, "--format=json", "-A", "all", `--deny=${rule}`, "probe.ts"],
    root,
    "rule validation",
  );
  if (![0, 1].includes(result.status) || result.stdout.trim() === "") return false;
  const report = JSON.parse(result.stdout) as { number_of_rules: number };
  return report.number_of_rules > 0;
}

interface Finding {
  filename: string;
  code: string;
  message: string;
  help?: string;
  labels: { span: { line: number } }[];
}

interface Scan {
  findings: Finding[];
  unscanned: Set<string>;
}

async function scan(
  root: string,
  files: Snapshot,
  rule: string,
  qualifiedRule: string,
): Promise<Scan> {
  const findings: Finding[] = [];
  const unscanned = new Set<string>();
  if (files.size === 0) return { findings, unscanned };
  mkdirSync(root);
  for (const [file, blob] of files) {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, git(["cat-file", "blob", blob], "Fetch missing Git blobs, then rerun."));
  }
  writeFileSync(
    path.join(root, ".oxlintrc.json"),
    JSON.stringify({
      plugins,
      jsPlugins: [suppressionPlugin],
      rules: { "ratchet/suppressions": ["error", qualifiedRule] },
    }),
  );
  const result = await runOxlint(
    [...scanOptions, "--format=json", "-A", "all", `--deny=${rule}`, "."],
    root,
    `${path.basename(root)} scan`,
  );
  if (
    result.stderr.trim() !== "" ||
    ![0, 1].includes(result.status) ||
    result.stdout.trim() === ""
  ) {
    throw new Error(
      `${result.stderr.trim() || "Oxlint failed"}. Run pnpm install --frozen-lockfile and verify --rule with oxlint --rules.`,
    );
  }
  const report = JSON.parse(result.stdout) as { diagnostics: Finding[]; number_of_files: number };
  for (const finding of report.diagnostics) {
    if (!finding.code) {
      unscanned.add(finding.filename);
    } else if (finding.code === "ratchet(suppressions)") {
      const line = /Directive at (\d+):/u.exec(finding.message)?.[1];
      findings.push({
        ...finding,
        code: rule,
        message: "inline lint suppression",
        help: `Remove the disable directive and satisfy ${rule} in the source.`,
        labels: [{ span: { line: Number(line ?? 1) } }],
      });
    } else {
      findings.push(finding);
    }
  }
  if (report.number_of_files !== files.size) {
    const listed = await runOxlint(
      [...scanOptions, "--debug=files", "."],
      root,
      `${path.basename(root)} file discovery`,
    );
    const scanned = new Set(listed.stdout.split("\n"));
    for (const file of files.keys()) {
      if (!scanned.has(file)) unscanned.add(file);
    }
  }
  return { findings, unscanned };
}

function allowance({ filename, code, message }: Finding): { key: string; weight: number } {
  if (code !== "eslint(max-lines)") {
    // Keep the surrounding diagnostic text, but ignore quoted identifier renames.
    const normalized = isSyntaxDiagnostic(code)
      ? message
      : message.replaceAll(
          /(['"`])[$_\p{ID_Start}][$_\u200c\u200d\p{ID_Continue}]*\1/gu,
          "$1<identifier>$1",
        );
    return { key: JSON.stringify([filename, code, normalized]), weight: 1 };
  }
  const lines = /^File has too many lines \((\d+)\)\.$/u.exec(message)?.[1];
  if (lines === undefined) {
    throw new Error(
      `${filename}: Unrecognized max-lines diagnostic. Use the pinned Oxlint version and rerun.`,
    );
  }
  return { key: JSON.stringify([filename, code]), weight: Number(lines) };
}

function isSyntaxDiagnostic(code: string): boolean {
  return /^(?:TS\(\d+\)|(?:oxc|oxlint)\((?:parse|syntax)[^)]*\))$/iu.test(code);
}

function regressions(before: Finding[], after: Finding[], baseFiles: Snapshot): string[] {
  const allowances = new Map<string, number>();
  for (const finding of before) {
    const { key, weight } = allowance(finding);
    allowances.set(key, (allowances.get(key) ?? 0) + weight);
  }
  const byFile = new Map<string, { finding: Finding; count: number }>();
  for (const finding of after) {
    const { key, weight } = allowance(finding);
    const remaining = allowances.get(key) ?? 0;
    if (remaining >= weight) {
      allowances.set(key, remaining - weight);
      continue;
    }
    const help =
      finding.code === "eslint(max-lines)" && remaining > 0
        ? `Shorten the file to at most ${remaining} lines, its count at the merge base.`
        : finding.help;
    const group = JSON.stringify([finding.filename, isSyntaxDiagnostic(finding.code)]);
    const previous = byFile.get(group);
    byFile.set(group, {
      finding: previous?.finding ?? (help === undefined ? finding : { ...finding, help }),
      count: (previous?.count ?? 0) + 1,
    });
  }
  return [...byFile.keys()].sort().flatMap((group) => {
    const regression = byFile.get(group);
    if (regression === undefined) return [];
    const { finding, count } = regression;
    const file = finding.filename;
    const fix = isSyntaxDiagnostic(finding.code)
      ? "Fix the syntax, then rerun the ratchet."
      : (finding.help ?? `Refactor the changed code to satisfy ${finding.code}.`);
    const rename = baseFiles.has(file)
      ? ""
      : "; if the file was only renamed, fix the finding or move it in a separate change.";
    return singleLine(
      `${file}:${finding.labels[0]?.span.line ?? 1}: swarmready-check(ratchet): ${count} added ${finding.code} finding(s); first: ${finding.message.replace(/\.$/u, "")}. ${rename === "" ? fix : fix.replace(/\.$/u, "")}${rename}`,
    );
  });
}

async function skipOversized(before: Snapshot, after: Snapshot): Promise<Set<string>> {
  const blobs = [...new Set([...before.values(), ...after.values()])];
  if (blobs.length === 0) return new Set();
  const result = await runCommandAsync(
    "git",
    ["cat-file", "--batch-check=%(objectsize)"],
    process.cwd(),
    { timeout: 10_000, input: `${blobs.join("\n")}\n` },
  );
  const lines = result.stdout.split("\n");
  if (
    result.status !== 0 ||
    lines.length !== blobs.length + 1 ||
    lines.at(-1) !== "" ||
    lines.slice(0, -1).some((line) => !/^\d+$/u.test(line) || !Number.isSafeInteger(Number(line)))
  ) {
    throw new Error(
      "Could not determine Git blob sizes. Fetch missing Git blobs and rerun the ratchet.",
    );
  }
  const sizes = new Map(blobs.map((blob, index) => [blob, Number(lines[index])]));
  const oversized = new Set<string>();
  for (const snapshot of [before, after]) {
    for (const [file, blob] of snapshot) {
      const size = sizes.get(blob) ?? 0;
      if (size > maxBlobBytes) oversized.add(file);
    }
  }
  for (const file of [...oversized].sort()) {
    before.delete(file);
    after.delete(file);
    console.error(
      singleLine(
        `${file}: swarmready-check(ratchet): skipped; blob exceeds the 8 MiB size limit. Split the file below 8 MiB, then rerun the ratchet.`,
      ),
    );
  }
  return oversized;
}

async function main(): Promise<void> {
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
  const temp = mkdtempSync(path.join(os.tmpdir(), "swarmready-ratchet-"));
  const interrupt = (signal: NodeJS.Signals) => {
    killActiveCommandGroups();
    rmSync(temp, { recursive: true, force: true });
    process.removeAllListeners(signal);
    process.kill(process.pid, signal);
  };
  const term = () => interrupt("SIGTERM");
  const int = () => interrupt("SIGINT");
  process.once("SIGTERM", term);
  process.once("SIGINT", int);
  try {
    const qualifiedRule = await validateRule(values.rule, temp);
    const { before, after } = changedSources(comparisonBase(values.base));
    const oversized = await skipOversized(before, after);
    const base = await scan(path.join(temp, "base"), before, values.rule, qualifiedRule);
    const head = await scan(path.join(temp, "head"), after, values.rule, qualifiedRule);
    const unscanned = new Set([...base.unscanned, ...head.unscanned]);
    for (const file of [...unscanned].sort()) {
      const revisions =
        base.unscanned.has(file) && head.unscanned.has(file)
          ? "the merge base and HEAD"
          : base.unscanned.has(file)
            ? "the merge base"
            : "HEAD";
      console.error(
        singleLine(
          `${file}: swarmready-check(ratchet): Oxlint could not scan this file at ${revisions}. Fix its syntax or use an Oxlint-supported source path there, then rerun.`,
        ),
      );
    }
    if (unscanned.size > 0 || oversized.size > 0) {
      process.exitCode = 2;
      return;
    }
    const deleted = new Map<string, number>();
    for (const { filename } of base.findings) {
      if (!after.has(filename)) deleted.set(filename, (deleted.get(filename) ?? 0) + 1);
    }
    for (const file of [...deleted.keys()].sort()) {
      const count = deleted.get(file);
      console.error(
        singleLine(
          `${file}: swarmready-check(ratchet): Removed path had ${count} base finding(s) for ${values.rule}. Verify the deletion preserves required behavior.`,
        ),
      );
    }
    const diagnostics = regressions(base.findings, head.findings, before);
    for (const line of diagnostics) console.error(line);
    if (diagnostics.length > 0) process.exitCode = 1;
  } finally {
    process.off("SIGTERM", term);
    process.off("SIGINT", int);
    rmSync(temp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  await main().catch((error: unknown) => reportCliError("ratchet", error));
}
