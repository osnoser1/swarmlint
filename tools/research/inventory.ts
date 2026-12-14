import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

import { runCommand } from "../git.ts";
import { git } from "./git.ts";
import type { LintConfig } from "./inventory-source.ts";
import { enabled, lintConfig, readBlob } from "./inventory-source.ts";
import {
  cell,
  listEntries,
  object,
  parseJsonc,
  printReport,
  privateOutput,
  required,
  runCli,
} from "./io.ts";
import { sourceComments } from "./script-source.ts";

interface Tsconfig {
  path: string;
  flags: Record<string, unknown>;
  extends?: unknown;
}

interface Suppression {
  directive: string;
  withReason: number;
  withoutReason: number;
}

interface RepositoryInventory {
  repo: string;
  ref: string;
  commit: string;
  lintConfigs: LintConfig[];
  enabledRules: string[];
  excludedFixtureConfigs: string[];
  suppressions: Suppression[];
  tsconfigs: Tsconfig[];
}

const lintFilename =
  /^(?:\.oxlintrc(?:\.jsonc?)?|oxlint\.config\.[cm]?[jt]s|\.eslintrc(?:\.(?:json|ya?ml|[cm]?js))?|eslint\.config\.[cm]?[jt]s|package\.json|biome\.jsonc?)$/u;
const compilerFilename = /^tsconfig(?:\.[^.]+)*\.jsonc?$/u;
const suppressionPathspecs = [".ts", ".tsx", ".js", ".jsx", ".cts", ".mts", ".cjs", ".mjs"].map(
  (extension) => `*${extension}`,
);

function suppressionFiles(repo: string, commit: string): string[] {
  const result = runCommand(
    "git",
    [
      "grep",
      "-z",
      "-l",
      "-I",
      "-E",
      "eslint-(disable|enable)|oxlint-(disable|enable)|@ts-(ignore|expect-error|nocheck)|biome-ignore",
      commit,
      "--",
      ...suppressionPathspecs,
    ],
    repo,
  );
  if (result.status > 1) {
    throw new Error(
      `Cannot scan suppressions in ${repo}. ${result.stderr.trim()} Verify the pinned commit and retry.`,
    );
  }
  return result.stdout
    .split("\0")
    .filter(Boolean)
    .map((file) => file.slice(commit.length + 1));
}

function defaultRef(repo: string): string {
  const cached = runCommand("git", ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"], repo);
  if (cached.status === 0 && cached.stdout.trim() !== "") return cached.stdout.trim();
  throw new Error(
    `Cannot resolve origin's default branch for ${repo}. Run git -C "${repo}" remote set-head origin --auto and retry.`,
  );
}

export function inventory(reposFile: string): {
  repositories: RepositoryInventory[];
  errors: { repo: string; message: string }[];
} {
  const repos = listEntries(reposFile);
  if (repos.length === 0)
    throw new Error(`${reposFile} is empty. Add one local repo path per line.`);
  const repositories: RepositoryInventory[] = [];
  const errors: { repo: string; message: string }[] = [];
  for (const repo of repos) {
    try {
      repositories.push(scanRepo(resolveRepo(repo, reposFile)));
    } catch (error) {
      errors.push({ repo, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return { repositories, errors };
}

function resolveRepo(repo: string, reposFile: string): string {
  if (repo.startsWith("~/")) return realpathSync(path.join(homedir(), repo.slice(2)));
  return realpathSync(path.resolve(path.dirname(reposFile), repo));
}

function scanRepo(repo: string): RepositoryInventory {
  const ref = defaultRef(repo);
  const commit = git(repo, "rev-parse", "--verify", `${ref}^{commit}`).trim();
  const files = trackedFiles(repo, commit);
  const snapshot = { repo, commit, files };
  const lintConfigs = [];
  const tsconfigs = [];
  const totals = new Map<string, Suppression>();
  for (const file of files) {
    const name = path.posix.basename(file);
    if (lintFilename.test(name)) {
      const config = lintConfig(snapshot, file, readBlob(snapshot, file));
      if (config !== undefined) lintConfigs.push(config);
    }
    if (compilerFilename.test(name)) {
      const config = object(parseJsonc(readBlob(snapshot, file), file));
      tsconfigs.push({
        path: file,
        flags: object(config.compilerOptions),
        extends: config.extends,
      });
    }
  }
  for (const file of suppressionFiles(repo, commit))
    countSuppressions(sourceComments(file, readBlob(snapshot, file)), totals);
  const excluded = new Set(
    lintConfigs
      .map((config) => config.path)
      .filter((file) => /(?:^|\/)(?:fixtures|__fixtures__)(?:\/|$)/iu.test(file)),
  );
  const enabledRules = [
    ...new Set(
      lintConfigs
        .filter((config) => !excluded.has(config.path))
        .flatMap((config) =>
          config.rules.filter((rule) => enabled(rule.setting)).map((rule) => rule.id),
        ),
    ),
  ].sort();
  return {
    repo,
    ref,
    commit,
    lintConfigs,
    enabledRules,
    excludedFixtureConfigs: [...excluded],
    suppressions: [...totals.values()],
    tsconfigs,
  };
}

function trackedFiles(repo: string, commit: string): Set<string> {
  const records = git(repo, "ls-tree", "-rz", "--full-tree", commit).split("\0");
  const files = records.flatMap((record) => {
    const match = /^100(?:644|755) blob [a-f\d]+\t([^]+)$/u.exec(record);
    return match?.[1] === undefined ? [] : [match[1]];
  });
  return new Set(files);
}

function countSuppressions(comments: string[], totals: Map<string, Suppression>): void {
  for (const token of comments) {
    const directive =
      /^\/[/*]\s*\*?\s*(?<name>(?:eslint|oxlint)-(?:disable(?:-next-line|-line)?|enable)|@ts-(?:ignore|expect-error|nocheck)|biome-ignore(?:-all|-start|-end)?)(?=$|[\s:*])(?<tail>[^]*)$/u.exec(
        token,
      );
    const name = directive?.groups?.name;
    if (name === undefined) continue;
    const trailing = (directive?.groups?.tail ?? "").replace(/\*\/$/u, "").trim();
    const hasReason = suppressionReason(name, trailing);
    const total = totals.get(name) ?? { directive: name, withReason: 0, withoutReason: 0 };
    if (hasReason) total.withReason += 1;
    else total.withoutReason += 1;
    totals.set(name, total);
  }
}

function suppressionReason(name: string, trailing: string): boolean {
  if (name.startsWith("@ts-")) return /[\p{L}\p{N}]/u.test(trailing);
  if (name.startsWith("biome-")) return /:\s*\S/u.test(trailing);
  return /(?:^|\s)--\s+\S/u.test(trailing);
}

function markdown(result: ReturnType<typeof inventory>): string {
  const rows = result.repositories.map(
    ({ repo, commit, lintConfigs, enabledRules, suppressions, tsconfigs }) => {
      const reasons = suppressions.reduce((sum, item) => sum + item.withReason, 0);
      const missing = suppressions.reduce((sum, item) => sum + item.withoutReason, 0);
      return `| ${cell(repo)} | ${commit.slice(0, 12)} | ${lintConfigs.length} | ${enabledRules.length} | ${reasons} / ${missing} | ${tsconfigs.length} |`;
    },
  );
  return [
    "| Repo | Commit | Lint configs | Enabled rules | Suppressions with / without reason | TS configs |",
    "| --- | --- | ---: | ---: | ---: | ---: |",
    ...rows,
    "",
    ...result.repositories.flatMap(({ repo, excludedFixtureConfigs }) =>
      excludedFixtureConfigs.map(
        (file) => `- Excluded fixture config in ${cell(repo)}: ${cell(file)}`,
      ),
    ),
    ...result.errors.map(({ repo, message }) => `Error in ${repo}: ${message}`),
    "",
  ].join("\n");
}

const usage = "pnpm --silent research:inventory --repos <file> [--out <file>]";

function main(): void {
  const { values } = parseArgs({ options: { repos: { type: "string" }, out: { type: "string" } } });
  const out = privateOutput(values.out);
  const result = inventory(required(values.repos, "--repos"));
  printReport(result, markdown(result), out);
  if (result.errors.length > 0) process.exitCode = 1;
}

if (import.meta.main) runCli(main, usage);
