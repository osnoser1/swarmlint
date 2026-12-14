import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { runCommand } from "../git.ts";
import { git } from "./git.ts";
import {
  cell,
  inside,
  listEntries,
  object,
  parseJson,
  printReport,
  privateOutput,
  required,
  runCli,
} from "./io.ts";
import type { RuleMeasurement, Runner } from "./measure-rules.ts";
import {
  commandDetails,
  isScriptConfig,
  measureRule,
  parseCandidate,
  ruleConfig,
  splitEntry,
} from "./measure-rules.ts";

interface Options {
  repo: string;
  commit: string;
  config: string;
  candidates?: string;
  tsconfigFlags?: string;
  noInstall?: boolean;
  perFunction?: boolean;
  timings?: boolean;
}

interface FlagMeasurement {
  flag: string;
  value: string | number | boolean;
  count: number;
  delta: number;
}

interface MeasurementError {
  kind: "candidate" | "flag" | "baseline";
  entry: string;
  message: string;
}

interface Measurement {
  repo: string;
  commit: string;
  config: string;
  versions: { node: string; oxlint: string | null; tsrs: string | null };
  rules: RuleMeasurement[];
  tsconfigFlags: FlagMeasurement[];
  tsconfigBaseline: number | null;
  errors: MeasurementError[];
}

export function measure(options: Options, run: Runner = runCommand): Measurement {
  if (!/^(?:[a-f\d]{40}|[a-f\d]{64})$/iu.test(options.commit)) {
    throw new Error(
      "Expected a full commit SHA. Run git rev-parse <ref> and pass the result to --commit.",
    );
  }
  const source = realpathSync(options.repo);
  const commit = git(source, "rev-parse", "--verify", `${options.commit}^{commit}`).trim();
  const entries = options.candidates === undefined ? [] : listEntries(options.candidates);
  const flags = options.tsconfigFlags === undefined ? [] : listEntries(options.tsconfigFlags);
  if (entries.length + flags.length === 0) {
    throw new Error(
      "No measurements requested. Supply a non-empty --candidates or --tsconfig-flags list.",
    );
  }
  const scratch = mkdtempSync(path.join(tmpdir(), "swarmready-measure-"));
  const clone = path.join(scratch, "git");
  const checkout = path.join(scratch, "worktree");
  try {
    git(scratch, "clone", "--local", "--shared", "--no-checkout", "--", source, clone);
    git(clone, "worktree", "add", "--detach", checkout, commit);
    return measureCheckout(options, { source, commit, checkout }, { entries, flags }, run);
  } finally {
    // The private clone owns the worktree registration and is removed along with it.
    rmSync(scratch, { recursive: true, force: true });
  }
}

function measureCheckout(
  options: Options,
  location: { source: string; commit: string; checkout: string },
  inputs: { entries: string[]; flags: string[] },
  run: Runner,
): Measurement {
  const config = findConfig(location.checkout, options.config, inputs.entries.length > 0);
  const cwd = path.dirname(config);
  if (options.noInstall !== true) {
    const result = run("pnpm", ["install", "--frozen-lockfile"], cwd);
    if (result.status !== 0) {
      throw new Error(
        `Install failed. ${commandDetails(result)} Fix the pinned lockfile or supply installed tools on PATH and use --no-install.`,
      );
    }
  }
  const tool: Runner =
    options.noInstall === true
      ? run
      : (command, args, directory) => run("pnpm", ["exec", command, ...args], directory);
  const node = tool("node", ["--version"], cwd);
  if (node.status !== 0 || node.stdout.trim() === "") {
    throw new Error(
      `Cannot record the Node version. ${commandDetails(node)} Check node --version and retry.`,
    );
  }
  const versions = {
    node: node.stdout.trim(),
    oxlint: toolVersion("oxlint", cwd, tool, {
      needed: inputs.entries.length > 0,
      noInstall: options.noInstall === true,
    }),
    tsrs: toolVersion("tsrs", cwd, tool, {
      needed: inputs.flags.length > 0,
      noInstall: options.noInstall === true,
    }),
  };
  const errors: MeasurementError[] = [];
  const rules = measureCandidates({ ...options, config }, inputs.entries, tool, errors);
  const baseline =
    inputs.flags.length === 0
      ? null
      : (attempt(errors, "baseline", "tsconfig baseline", () =>
          compilerCount([], cwd, location.checkout, tool),
        ) ?? null);
  const tsconfigFlags =
    baseline === null
      ? []
      : inputs.flags.flatMap(
          (entry) =>
            attempt(errors, "flag", entry, () => [
              measureFlag(entry, baseline, { cwd, root: location.checkout }, tool),
            ]) ?? [],
        );
  return {
    repo: location.source,
    commit: location.commit,
    config: options.config,
    versions,
    rules,
    tsconfigBaseline: baseline,
    tsconfigFlags,
    errors,
  };
}

function measureCandidates(
  options: Options,
  entries: string[],
  run: Runner,
  errors: MeasurementError[],
): RuleMeasurement[] {
  if (entries.length === 0) return [];
  const { config } = options;
  const render = ruleConfig(config);
  const perFunction = options.perFunction ?? false;
  const timings = options.timings ?? false;
  return entries.flatMap(
    (entry) =>
      attempt(errors, "candidate", entry, () => {
        const candidate = parseCandidate(entry, options.candidates ?? "", perFunction);
        return [
          measureRule(
            candidate,
            { config, contents: render(candidate), perFunction, timings },
            run,
          ),
        ];
      }) ?? [],
  );
}

function attempt<T>(
  errors: MeasurementError[],
  kind: MeasurementError["kind"],
  entry: string,
  run: () => T,
): T | undefined {
  try {
    return run();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    errors.push({ kind, entry, message: message.replaceAll(/\s+/gu, " ").trim() });
    return undefined;
  }
}

function toolVersion(
  command: string,
  cwd: string,
  run: Runner,
  options: { needed: boolean; noInstall: boolean },
): string | null {
  try {
    const result = run(command, ["--version"], cwd);
    const version = result.stdout.trim() || result.stderr.trim();
    if (result.status === 0 && version !== "") return version;
    throw new Error(
      `Cannot record the ${command} version. ${commandDetails(result)} Check ${command} --version and retry.`,
    );
  } catch (error) {
    const missing =
      error instanceof Error &&
      ((error as NodeJS.ErrnoException).code === "ENOENT" ||
        error.message.includes(`spawn ${command} ENOENT`));
    if (options.needed && options.noInstall && missing) {
      throw new Error(
        `Cannot run ${command}. Put ${command} on PATH or drop --no-install and retry.`,
      );
    }
    if (options.needed) throw error;
    return null;
  }
}

function findConfig(checkout: string, relative: string, forRules: boolean): string {
  const config = path.resolve(checkout, relative);
  if (path.isAbsolute(relative) || !inside(checkout, config)) {
    throw new Error(
      "The lint config must stay in the detached worktree. Pass a repo-relative --config path.",
    );
  }
  let resolved: string;
  try {
    resolved = realpathSync(config);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    throw new Error(
      `Cannot find config ${relative}. Pass an existing repo-relative --config path.`,
    );
  }
  if (!inside(checkout, resolved)) {
    throw new Error(
      "The lint config must stay in the detached worktree. Pass a repo-relative --config path.",
    );
  }
  if (forRules && !/\.jsonc?$/iu.test(relative) && !isScriptConfig(relative)) {
    throw new Error(
      `Unsupported base config ${relative}. Use a JSON, JSONC, JavaScript, or TypeScript config with --config.`,
    );
  }
  return config;
}

function measureFlag(
  entry: string,
  baseline: number,
  location: { cwd: string; root: string },
  run: Runner,
): FlagMeasurement {
  const [flag, raw] = splitEntry(entry);
  const value = raw === undefined ? true : parseJson(raw, entry);
  if (
    !/^[a-z][\w]*$/iu.test(flag) ||
    /^(?:noemit|project|build|watch|pretty|version|help|showconfig|listfilesonly)$/iu.test(flag)
  ) {
    throw new Error(
      `Invalid compiler option ${flag}. Use a tsconfig compiler option without leading dashes.`,
    );
  }
  if (typeof value !== "boolean" && typeof value !== "string" && typeof value !== "number") {
    throw new Error(`Invalid value for ${flag}. Use a JSON string, number, or boolean.`);
  }
  const count = compilerCount([`--${flag}`, String(value)], location.cwd, location.root, run);
  return { flag, value, count, delta: count - baseline };
}

const compilerScript = fileURLToPath(new URL("./compiler-diagnostics.ts", import.meta.url));

function compilerCount(args: string[], cwd: string, root: string, run: Runner): number {
  const result = run("node", [compilerScript, root, ...args], cwd);
  if (result.stdout.trimStart().startsWith("{")) {
    const output = object(parseJson(result.stdout, "tsrs diagnostic result"));
    if (result.status === 0 && typeof output.count === "number") return output.count;
    if (typeof output.error === "string") {
      throw new Error(`tsrs failed. ${output.error} Check the option with tsrs --help.`);
    }
  }
  throw new Error(
    `Cannot read tsrs diagnostics. ${commandDetails(result)} Check the installed tsrs version.`,
  );
}

function markdown(result: Measurement): string {
  const rows = [
    ...result.rules.map(
      ({ id, options, count }) =>
        [`${id}${options === undefined ? "" : ` ${JSON.stringify(options)}`}`, count] as const,
    ),
    ...(result.tsconfigBaseline === null
      ? []
      : [["tsconfig baseline", result.tsconfigBaseline] as const]),
    ...result.tsconfigFlags.map(
      ({ flag, value, count, delta }) =>
        [`--${flag} ${value} (delta ${delta >= 0 ? "+" : ""}${delta})`, count] as const,
    ),
  ];
  return [
    "| Candidate | Diagnostics |",
    "| --- | ---: |",
    ...rows.map(([name, count]) => `| ${cell(name)} | ${count} |`),
    "",
    ...result.errors.map(({ kind, entry, message }) => `Error in ${kind} ${entry}: ${message}`),
    "",
  ].join("\n");
}

const usage =
  "pnpm --silent research:measure --repo <path> --commit <sha> --config <path> [--candidates <file>] [--tsconfig-flags <file>] [--per-function] [--no-install] [--timings] [--out <file>]";

function main(): void {
  const { values } = parseArgs({
    options: {
      repo: { type: "string" },
      commit: { type: "string" },
      config: { type: "string" },
      candidates: { type: "string" },
      "tsconfig-flags": { type: "string" },
      "no-install": { type: "boolean" },
      "per-function": { type: "boolean" },
      timings: { type: "boolean" },
      out: { type: "string" },
    },
  });
  const repo = required(values.repo, "--repo");
  const target =
    values.out === undefined
      ? undefined
      : git(realpathSync(repo), "rev-parse", "--show-toplevel").trim();
  const out = privateOutput(values.out, target);
  const result = measure({
    repo,
    commit: required(values.commit, "--commit"),
    config: required(values.config, "--config"),
    ...(values.candidates === undefined ? {} : { candidates: values.candidates }),
    ...(values["tsconfig-flags"] === undefined ? {} : { tsconfigFlags: values["tsconfig-flags"] }),
    noInstall: values["no-install"] ?? false,
    perFunction: values["per-function"] ?? false,
    timings: values.timings ?? false,
  });
  printReport(result, markdown(result), out);
  if (result.errors.length > 0) process.exitCode = 1;
}

if (import.meta.main) runCli(main, usage);
