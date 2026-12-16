import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { parseOptions, reportCliError } from "../diagnostic.ts";
import { gitFiles, runCommand } from "../git.ts";
import { git } from "./git.ts";
import { array, object, parseJson } from "./io.ts";
import {
  commandDetails,
  eslintAlias,
  lintOutput,
  parseCandidate,
  readRuleConfig,
  withCandidateRule,
} from "./measure-rules.ts";

const oxlint = fileURLToPath(new URL("../../node_modules/oxlint/bin/oxlint", import.meta.url));
const command = "pnpm --silent research:rule-timing";
const usage = `${command} <rule-id> [--options <json>] [--config <file> | --preset <name>...] [--pairs <n>] [--dir <path>]`;

function main(): void {
  const args = process.argv.slice(2);
  const { positionals, values } = parseOptions(
    {
      args,
      allowPositionals: true,
      options: {
        options: { type: "string" },
        config: { type: "string" },
        preset: { type: "string", multiple: true },
        pairs: { type: "string", default: "9" },
        dir: { type: "string", default: "." },
      },
    },
    usage,
  );
  const [id] = positionals;
  if (id === undefined || positionals.length !== 1 || /\s/u.test(id)) {
    throw new Error(`Pass one Oxlint rule ID. Usage: ${usage}`);
  }
  if (values.config !== undefined && values.preset !== undefined) {
    throw new Error("Choose either --config or --preset.");
  }
  const pairs = Number(values.pairs);
  if (!/^\d+$/u.test(values.pairs) || !Number.isSafeInteger(pairs) || pairs < 1) {
    throw new Error("Pass a positive integer to --pairs.");
  }
  const candidate = parseCandidate(
    values.options === undefined ? id : `${id} ${values.options}`,
    "the command line (put a JSON object after --options)",
    false,
  );
  const cwd = resolveDirectory(values.dir);
  const root = git(cwd, "rev-parse", "--show-toplevel").trim();
  const sha = treeSha(root);
  const { directory, config, source } = controlConfig(root, cwd, values.config, values.preset);
  const version = inspect(cwd, ["--version"]).trim();
  const token = randomUUID();
  const control = path.join(directory, `.swarmready-timing-${token}-control.json`);
  const toggled = path.join(directory, `.swarmready-timing-${token}-toggled.json`);
  try {
    writeFileSync(control, JSON.stringify(config), { flag: "wx" });
    const effective = effectiveConfig(cwd, control);
    const controlSetting = ruleSetting(effective, candidate.id);
    const severity = ruleSeverity(controlSetting);
    const disabled = severity !== undefined && severity !== "allow";
    if (disabled && values.options !== undefined) {
      throw new Error(
        "The rule is already enabled in the control. Omit --options to toggle it off.",
      );
    }
    writeFileSync(toggled, JSON.stringify(withCandidateRule(config, { ...candidate, disabled })), {
      flag: "wx",
    });
    const changed = effectiveConfig(cwd, toggled);
    const toggledSetting = ruleSetting(changed, candidate.id);
    if (
      ruleSeverity(toggledSetting) !== (disabled ? "allow" : "deny") ||
      !isDeepStrictEqual(withoutRule(effective, candidate.id), withoutRule(changed, candidate.id))
    ) {
      throw new Error(
        "The toggle changed more than one rule or had no effect. Check the rule and its plugin in --config or --preset.",
      );
    }
    const files = lintFiles(cwd, control);
    const result = timePairs({ cwd, control, toggled, files, id: candidate.id, pairs, disabled });
    if (treeSha(root) !== sha) {
      throw new Error("The checkout changed during measurement. Retry from a stable checkout.");
    }
    const reproduce = [command, ...args.map(shellArg)].join(" ");
    process.stdout.write(
      `${JSON.stringify({
        sha,
        oxlint: version,
        node: process.version,
        rule: candidate.id,
        ...(candidate.options === undefined ? {} : { options: candidate.options }),
        config: source,
        files: files.length,
        pairs,
        control: { setting: controlSetting ?? "allow", ...result.control },
        toggled: { setting: toggledSetting, ...result.toggled },
        pairedMedianDeltaMs: result.medianDelta,
        pairedDeltaRangeMs: result.range,
        command: reproduce,
      })}\n`,
    );
  } finally {
    rmSync(control, { force: true });
    rmSync(toggled, { force: true });
  }
}

function resolveDirectory(directory: string): string {
  try {
    return realpathSync(directory);
  } catch (error) {
    throw new Error(`Cannot open ${directory}. Pass an existing Git directory to --dir.`, {
      cause: error,
    });
  }
}

function treeSha(root: string): string {
  if (git(root, "status", "--porcelain=v1", "--untracked-files=no") !== "") {
    throw new Error(
      "The measured Git tree has tracked changes. Commit them or use a clean worktree.",
    );
  }
  return git(root, "rev-parse", "HEAD").trim();
}

function controlConfig(
  root: string,
  cwd: string,
  configPath: string | undefined,
  presets: string[] | undefined,
): { directory: string; config: Record<string, unknown>; source: string | string[] } {
  const tracked = new Set(gitFiles(root));
  function trackedConfig(base: string, name: string): string {
    const file = path.resolve(base, name);
    if (
      !tracked.has(path.relative(root, file)) ||
      !/\.jsonc?$/iu.test(file) ||
      lstatSync(file, { throwIfNoEntry: false })?.isFile() !== true
    ) {
      throw new Error(
        `Cannot use ${name}. Pass a tracked JSON/JSONC file with --config or a preset name with --preset.`,
      );
    }
    return file;
  }
  if (presets !== undefined) {
    const extendsPaths = presets.map((name) => {
      if (!/^[\w-]+(?:\.source)?$/u.test(name)) {
        throw new Error("Pass a preset name such as --preset node-cli.source.");
      }
      return trackedConfig(root, `packages/swarmready/presets/${name}.json`);
    });
    return { directory: cwd, config: { extends: extendsPaths }, source: presets };
  }
  const file = trackedConfig(cwd, configPath ?? ".oxlintrc.json");
  return {
    directory: path.dirname(file),
    config: readRuleConfig(file),
    source: path.relative(root, file),
  };
}

function inspect(cwd: string, args: string[]): string {
  const result = runCommand(process.execPath, [oxlint, ...args], cwd);
  if (result.status !== 0) {
    throw new Error(
      `Oxlint ${args[0]} failed. ${commandDetails(result)} Check the config and install the pinned tools with pnpm install --frozen-lockfile.`,
    );
  }
  return result.stdout;
}

function effectiveConfig(cwd: string, config: string): Record<string, unknown> {
  return object(parseJson(inspect(cwd, ["--print-config", "-c", config]), "Oxlint --print-config"));
}

function matchingRule(rules: unknown, id: string): [string, unknown] | undefined {
  return Object.entries(object(rules)).find(([key]) => eslintAlias(key) === eslintAlias(id));
}

function ruleSetting(config: Record<string, unknown>, id: string): unknown {
  if (
    array(config.overrides).some(
      (override) => matchingRule(object(override).rules, id) !== undefined,
    )
  ) {
    throw new Error(
      `Overrides set ${id} for only part of the tree. Choose a control config without overrides for that rule.`,
    );
  }
  return matchingRule(config.rules, id)?.[1];
}

function ruleSeverity(setting: unknown): unknown {
  return Array.isArray(setting) ? setting[0] : setting;
}

function withoutRule(config: Record<string, unknown>, id: string): Record<string, unknown> {
  const rules = { ...object(config.rules) };
  const entry = matchingRule(rules, id);
  if (entry !== undefined) delete rules[entry[0]];
  return { ...config, rules };
}

function lintFiles(cwd: string, config: string): string[] {
  const files = gitFiles(cwd)
    .filter((file) => lstatSync(path.join(cwd, file), { throwIfNoEntry: false })?.isFile() === true)
    .map((file) => `./${file}`)
    .sort();
  if (files.length === 0)
    throw new Error("No tracked files selected. Point --dir at a source directory.");
  const selected = inspect(cwd, [
    "--debug",
    "files",
    "--disable-nested-config",
    "-c",
    config,
    "--",
    ...files,
  ])
    .split(/\r?\n/u)
    .filter(Boolean)
    .sort();
  if (selected.length === 0) {
    throw new Error("No lintable files selected. Check --dir and the config's ignore patterns.");
  }
  return selected.map((file) => `./${file}`);
}

interface TimingRun {
  cwd: string;
  control: string;
  toggled: string;
  files: string[];
  id: string;
  pairs: number;
  disabled: boolean;
}

interface Scope {
  rules: number;
  diagnostics: number;
}

function sample(run: TimingRun, config: string): { ms: number; scope: Scope } {
  const start = performance.now();
  const result = runCommand(
    process.execPath,
    [
      oxlint,
      "--threads",
      "1",
      "--disable-nested-config",
      "-f",
      "json",
      "-c",
      config,
      "--",
      ...run.files,
    ],
    run.cwd,
  );
  const ms = performance.now() - start;
  const { files, rules, diagnostics } = lintOutput(result, run.id);
  if (files !== run.files.length || typeof rules !== "number") {
    throw new Error(
      "Oxlint linted an unexpected scope. Check the tracked file paths and ignore patterns in --dir.",
    );
  }
  return { ms, scope: { rules, diagnostics: diagnostics.length } };
}

function timePairs(run: TimingRun): {
  control: Scope & { medianMs: number };
  toggled: Scope & { medianMs: number };
  medianDelta: number;
  range: [number, number];
} {
  const control = sample(run, run.control).scope;
  const toggled = sample(run, run.toggled).scope;
  if (toggled.rules - control.rules !== (run.disabled ? -1 : 1)) {
    throw new Error(
      "The active rule count did not change by one. Check the plugin and whether the rule requires options.typeAware in the control config.",
    );
  }
  const controlTimes: number[] = [];
  const toggledTimes: number[] = [];
  const deltas: number[] = [];
  for (let pair = 0; pair < run.pairs; pair++) {
    const toggleFirst = pair % 2 === 0;
    const first = sample(run, toggleFirst ? run.toggled : run.control);
    const second = sample(run, toggleFirst ? run.control : run.toggled);
    const [a, b] = toggleFirst ? [second, first] : [first, second];
    if (!isDeepStrictEqual(a.scope, control) || !isDeepStrictEqual(b.scope, toggled)) {
      throw new Error(
        "Lint scope or diagnostic counts changed between runs. Retry with stable inputs.",
      );
    }
    controlTimes.push(a.ms);
    toggledTimes.push(b.ms);
    deltas.push(b.ms - a.ms);
  }
  deltas.sort((a, b) => a - b);
  return {
    control: { ...control, medianMs: median(controlTimes) },
    toggled: { ...toggled, medianMs: median(toggledTimes) },
    medianDelta: median(deltas),
    range: [round(deltas[0] ?? 0), round(deltas.at(-1) ?? 0)],
  };
}

function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle] ?? 0;
  return round(sorted.length % 2 === 0 ? (upper + (sorted[middle - 1] ?? 0)) / 2 : upper);
}

function round(ms: number): number {
  return Number(ms.toFixed(3));
}

function shellArg(arg: string): string {
  return `'${arg.replaceAll("'", "'\\''")}'`;
}

try {
  main();
} catch (error) {
  reportCliError("rule-timing", error);
}
