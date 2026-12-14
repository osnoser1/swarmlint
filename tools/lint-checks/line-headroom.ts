import { lstatSync, readFileSync, statSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parseOptions, singleLine } from "../diagnostic.ts";
import { runCommand, runCommandAsync } from "../git.ts";
import { countLines } from "./lib/line-headroom-count.ts";

const check = "swarmready-check(line-headroom)";
const usage =
  "node tools/lint-checks/line-headroom.ts [--base <ref>] [--max <lines>] [--exclude <glob>] [--verbose]";
const sourceExtension = /\.[cm]?[jt]sx?$/u;
const hashTimeout = 1_000;
// Git can run clean filters while listing changes; never let one block lint.
const gitTimeout = 10_000;

const oxlint = fileURLToPath(new URL("../../node_modules/oxlint/bin/oxlint", import.meta.url));
const unsafeConfig = new Error(
  "Skipped: could not read Oxlint configuration. Replace non-regular configuration files or pass --max.",
);

type Options = { max?: number; skipComments?: boolean; skipBlankLines?: boolean };
type MaxLines = string | number | [string | number, (Options | number)?];
interface OxlintConfig {
  extends?: string[];
  categories?: unknown;
  rules?: { "max-lines"?: MaxLines; "eslint/max-lines"?: MaxLines };
  overrides?: (Pick<OxlintConfig, "rules"> & { files: string[]; excludeFiles?: string[] })[];
}

function directConfig(root: string): OxlintConfig {
  const seen = new Set<string>();
  const combined: OxlintConfig = { rules: {}, overrides: [] };
  function visit(file: string): void {
    if (seen.has(file) || !file.endsWith(".json")) throw new Error("unsupported config");
    seen.add(file);
    if (!statSync(file).isFile()) throw unsafeConfig;
    const config = JSON.parse(readFileSync(file, "utf8")) as OxlintConfig;
    if (config.categories !== undefined || !Array.isArray(config.extends ?? []))
      throw new Error("unsupported config");
    for (const base of config.extends ?? []) {
      if (typeof base !== "string" || !base.startsWith(".")) throw new Error("unsupported extends");
      visit(path.resolve(path.dirname(file), base));
    }
    const rule = maxLinesRule(config.rules);
    if (rule !== undefined) combined.rules = { "max-lines": rule };
    for (const override of config.overrides ?? []) {
      const candidate = maxLinesRule(override.rules);
      if (candidate === undefined) continue;
      if (!Array.isArray(override.files) || override.files.some((glob) => typeof glob !== "string"))
        throw new Error("unsupported override");
      const normalize = (glob: string) => {
        const trimmed = glob.startsWith("./") ? glob.slice(2) : glob;
        return glob.includes("/") ? trimmed : `**/${trimmed}`;
      };
      combined.overrides?.push({
        files: override.files.map(normalize),
        ...(override.excludeFiles === undefined
          ? {}
          : { excludeFiles: override.excludeFiles.map(normalize) }),
        rules: { "max-lines": candidate },
      });
    }
  }
  visit(path.join(root, ".oxlintrc.json"));
  return combined;
}

function maxLinesRule(rules: OxlintConfig["rules"]): MaxLines | undefined {
  if (rules?.["max-lines"] !== undefined && rules["eslint/max-lines"] !== undefined)
    throw new Error("ambiguous rule");
  return rules?.["max-lines"] ?? rules?.["eslint/max-lines"];
}

function loadConfig(root: string): OxlintConfig {
  try {
    return directConfig(root);
  } catch (error) {
    if (error === unsafeConfig) throw error;
    return printConfig(root);
  }
}

function printConfig(root: string): OxlintConfig {
  const result = runCommand(process.execPath, [oxlint, "--print-config"], root);
  if (result.status !== 0) {
    throw new Error(
      "Skipped: could not read Oxlint configuration. Run pnpm lint to diagnose it or pass --max.",
    );
  }
  return JSON.parse(result.stdout) as OxlintConfig;
}

function configuredLimit(config: OxlintConfig, file: string): Options | undefined {
  // Oxlint 1.97 prints normalized globs and keeps overrides in application order.
  let rule = maxLinesRule(config.rules);
  for (const override of config.overrides ?? []) {
    const candidate = maxLinesRule(override.rules);
    if (
      candidate !== undefined &&
      override.files.some((glob) => path.posix.matchesGlob(file, glob)) &&
      override.excludeFiles?.some((glob) => path.posix.matchesGlob(file, glob)) !== true
    ) {
      rule = candidate;
    }
  }
  const severity = Array.isArray(rule) ? rule[0] : rule;
  if (severity === undefined || severity === "allow" || severity === "off" || severity === 0)
    return undefined;
  if (!Array.isArray(rule)) return { max: 300 };
  const option = rule[1];
  return typeof option === "number" ? { max: option } : { ...option, max: option?.max ?? 300 };
}

// An exact rename keeps its source path so the caller can skip it only when the limit is unchanged.
interface Change {
  file: string;
  from?: string;
  blob?: string;
}

async function silentMissingBase(root: string, verbose: boolean): Promise<boolean> {
  const ci = process.env.CI;
  if (ci === undefined || ci === "" || ci === "false" || ci === "0" || verbose) return false;
  const shallow = await boundedGit(root, ["rev-parse", "--is-shallow-repository"]);
  return shallow.status === 0 && shallow.stdout.trim() === "true";
}

async function changedSources(
  root: string,
  base: string | undefined,
  verbose: boolean,
): Promise<Change[]> {
  const ref = base ?? "origin/main";
  const common = await boundedGit(root, ["merge-base", "--", "HEAD", ref]);
  if (common.status !== 0) {
    if (await silentMissingBase(root, verbose)) return [];
    throw new Error(
      `skipped: no Git merge base for ${ref}. In a Git checkout, run git fetch origin main (deepen shallow history if needed) or pass --base <available-ref>.`,
    );
  }
  const comparison = ["--no-relative", "--find-renames=100%", "-z", common.stdout.trim(), "--"];
  const fields = (
    await readDiff(root, ["--raw", "--no-abbrev", "--diff-filter=AMRT", ...comparison])
  )
    .split("\0")
    .filter(Boolean);
  const changes: Change[] = [];
  for (let index = 0; index < fields.length;) {
    // Raw entries: ":<old mode> <new mode> <old blob> <new blob> <status>", then one or two paths.
    const [, , blob = "", , status = ""] = (fields[index] ?? "").split(" ");
    if (status.startsWith("R")) {
      changes.push({ from: fields[index + 1] ?? "", file: fields[index + 2] ?? "", blob });
      index += 3;
    } else {
      changes.push({ file: fields[index + 1] ?? "" });
      index += 2;
    }
  }
  const listed = await boundedGit(root, ["ls-files", "-z", "--others", "--exclude-standard"]);
  if (listed.status !== 0)
    throw new Error("skipped: Git could not list untracked files. Check git status and retry.");
  const untracked = listed.stdout
    .split("\0")
    .filter(isSource)
    .filter(
      (file) => lstatSync(path.join(root, file), { throwIfNoEntry: false })?.isFile() === true,
    );
  const added = untracked.length === 0 ? [] : await untrackedAdditions(root, comparison, untracked);
  const unique = new Map<string, Change>();
  const verified = await verifyRenames(root, [...changes, ...added]);
  for (const change of verified)
    if (isSource(change.file) && !unique.has(change.file)) unique.set(change.file, change);
  return [...unique.values()].sort((left, right) => (left.file < right.file ? -1 : 1));
}

async function boundedGit(root: string, args: string[]) {
  const result = await runCommandAsync("git", args, root, gitTimeout);
  if (result.timedOut) {
    throw new Error(
      `skipped: git ${args[0]} did not finish within ${gitTimeout / 1000} s, often a blocking clean filter in .gitattributes. Run git status to find it, fix the filter, then rerun pnpm lint.`,
    );
  }
  return result;
}

async function readDiff(root: string, args: string[]): Promise<string> {
  const diff = await boundedGit(root, ["diff", ...args]);
  if (diff.status !== 0)
    throw new Error("skipped: Git could not list changed paths. Check git status and retry.");
  return diff.stdout;
}

function isSource(file: string): boolean {
  return sourceExtension.test(file);
}

async function untrackedAdditions(
  root: string,
  comparison: string[],
  files: string[],
): Promise<Change[]> {
  // Git diff detects staged moves. Pair unstaged destinations with deleted blobs once each.
  const deleted = (await readDiff(root, ["--raw", "--no-abbrev", "--diff-filter=D", ...comparison]))
    .split("\0")
    .flatMap((entry, index, entries) => {
      const blob =
        index % 2 === 0 ? /^:100[67]\d{2} 000000 ([a-f0-9]+) /u.exec(entry)?.[1] : undefined;
      return blob === undefined ? [] : [{ blob, path: entries[index + 1] ?? "" }];
    });
  const plain = files.map((file) => ({ file }));
  if (deleted.length === 0) return plain;
  const hashes = await hashFiles(root, files, []);
  if (hashes === undefined) return plain;
  return files.map((file, index) => {
    const old = deleted.findIndex(({ blob }) => blob === hashes[index]);
    if (old === -1) return { file };
    const pair = deleted.splice(old, 1)[0];
    return pair === undefined ? { file } : { file, from: pair.path, blob: pair.blob };
  });
}

// Git pairs renames after clean filters; skip a rename only if the raw bytes still match.
async function verifyRenames(root: string, changes: Change[]): Promise<Change[]> {
  const renamed = changes.filter((change) => change.from !== undefined && isSource(change.file));
  if (renamed.length === 0) return changes;
  const regular = await Promise.all(
    renamed.map(async (change) => {
      try {
        return (await lstat(path.join(root, change.file))).isFile();
      } catch {
        return false;
      }
    }),
  );
  const candidates = renamed.filter((_, index) => regular[index] === true);
  if (candidates.length === 0) return changes;
  const hashes = await hashFiles(
    root,
    candidates.map(({ file }) => file),
    ["--no-filters"],
  );
  const exact = new Set(
    candidates.filter((change, index) => hashes?.[index] === change.blob).map(({ file }) => file),
  );
  return changes.map((change) =>
    change.from === undefined || exact.has(change.file) ? change : { file: change.file },
  );
}

async function hashFiles(
  root: string,
  files: string[],
  options: string[],
): Promise<string[] | undefined> {
  // --stdin-paths accepts C-quoted paths, including names containing newlines.
  const input = files
    .map(
      (file) =>
        `"${file.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n")}"\n`,
    )
    .join("");
  const hash = await runCommandAsync("git", ["hash-object", ...options, "--stdin-paths"], root, {
    timeout: hashTimeout,
    input,
  });
  const hashes = hash.stdout.trimEnd().split("\n");
  return hash.status === 0 && hashes.length === files.length ? hashes : undefined;
}

async function fileLines(file: string, options: Options): Promise<number> {
  try {
    if (!(await lstat(file)).isFile()) return 0;
    const content = await readFile(file, "utf8");
    return countLines(content, options);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
}

async function main(): Promise<void> {
  const { values } = parseOptions(
    {
      options: {
        base: { type: "string" },
        max: { type: "string" },
        exclude: { type: "string", multiple: true },
        verbose: { type: "boolean" },
      },
    },
    usage,
  );
  const root = process.cwd();
  const max = values.max === undefined ? undefined : Number(values.max);
  if (max !== undefined && (!Number.isSafeInteger(max) || max < 1)) {
    throw new Error(`Set --max to a positive integer. Usage: ${usage}`);
  }
  let config: OxlintConfig | undefined;
  const optionsFor = (file: string): Options | undefined =>
    max === undefined ? configuredLimit((config ??= loadConfig(root)), file) : { max };
  const exclusions = (values.exclude ?? ["packages/swarmready/dist/**"]).map((glob) =>
    glob.startsWith("./") ? glob.slice(2) : glob,
  );
  for (const { file, from } of await changedSources(root, values.base, values.verbose === true)) {
    if (exclusions.some((glob) => path.posix.matchesGlob(file, glob))) continue;
    const options = optionsFor(file);
    if (options === undefined) continue;
    let lines: number;
    try {
      lines = await fileLines(path.join(root, file), options);
    } catch (error) {
      const reason = (error as NodeJS.ErrnoException).code ?? "read error";
      console.error(
        `${singleLine(file)}: ${check}: skipped, cannot read the file (${reason}). Restore read access or remove the file, then rerun pnpm lint.`,
      );
      continue;
    }
    if (lines === 0) continue;
    const limit = options.max;
    // An exact move under the same limit changes nothing; a move into a new limit is new exposure.
    if (
      from !== undefined &&
      isSource(from) &&
      !exclusions.some((glob) => path.posix.matchesGlob(from, glob)) &&
      JSON.stringify(optionsFor(from)) === JSON.stringify(options)
    )
      continue;
    if (limit !== undefined && lines >= Math.ceil(limit * 0.9)) {
      console.error(
        `${singleLine(file)}: ${check}: ${lines}/${limit} lines (90% threshold reached). Split by responsibility: move a cohesive block and its helpers into a sibling module and import it here.`,
      );
    }
  }
}

if (import.meta.main) {
  await main().catch((error: unknown) =>
    console.error(
      `${check}: ${singleLine(error instanceof Error ? error.message : String(error))}`,
    ),
  );
}
