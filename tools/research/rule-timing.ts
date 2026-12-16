import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { parseOptions, reportCliError } from "../diagnostic.ts";
import { gitFiles, repositoryRoot, runCommandAsync } from "../git.ts";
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
import { checkBuiltPlugin } from "./rule-timing-build.ts";
import { lintFiles, verifyDirectoryScope } from "./rule-timing-files.ts";
import { timePairs } from "./rule-timing-stats.ts";

const oxlint = fileURLToPath(new URL("../../node_modules/oxlint/bin/oxlint", import.meta.url));
const command = "pnpm --silent research:rule-timing";
const usage = `${command} <rule-id> [--options <json>] [--config <file> | --preset <name>...] [--pairs <n>] [--dir <path>]`;

async function main(): Promise<void> {
  const { positionals, values } = parseOptions(
    {
      args: process.argv.slice(2),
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
  const toolRoot = repositoryRoot();
  const foreign = root !== toolRoot;
  const toolSha = foreign ? git(toolRoot, "rev-parse", "HEAD").trim() : sha;
  const toolDirty = foreign && hasTrackedChanges(toolRoot);
  const { directory, config, source } = controlConfig(root, cwd, values.config, values.preset);
  checkBuiltPlugin(root, directory, config);
  const version = (await inspect(cwd, ["--version"])).trim();
  const token = randomUUID();
  const control = path.join(directory, `.swarmready-timing-${token}-control.json`);
  const toggled = path.join(directory, `.swarmready-timing-${token}-toggled.json`);
  const cleanup = () => {
    rmSync(control, { force: true });
    rmSync(toggled, { force: true });
  };
  const interrupt = (signal: NodeJS.Signals) => {
    cleanup();
    process.kill(process.pid, signal);
  };
  const signals = (["SIGINT", "SIGTERM", "SIGHUP"] as const).map((signal) => ({
    signal,
    handler: () => interrupt(signal),
  }));
  for (const { signal, handler } of signals) process.once(signal, handler);
  try {
    writeFileSync(control, JSON.stringify(config), { flag: "wx" });
    const effective = await effectiveConfig(cwd, control);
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
    const changed = await effectiveConfig(cwd, toggled);
    const toggledSetting = ruleSetting(changed, candidate.id) ?? "allow";
    if (
      ruleSeverity(toggledSetting) !== (disabled ? "allow" : "deny") ||
      !isDeepStrictEqual(withoutRule(effective, candidate.id), withoutRule(changed, candidate.id))
    ) {
      throw new Error(
        "The toggle changed more than one rule or had no effect. Check the rule and its plugin in --config or --preset.",
      );
    }
    const { files, paths } = await lintFiles(cwd, control, toggled, inspect);
    const result = await timePairs(pairs, disabled, (side) =>
      sample(cwd, side === "control" ? control : toggled, paths, files.length, candidate.id),
    );
    if (paths[0] === ".") await verifyDirectoryScope(cwd, control, toggled, files, inspect);
    if (treeSha(root) !== sha) {
      throw new Error("The checkout changed during measurement. Retry from a stable checkout.");
    }
    if (foreign && git(toolRoot, "rev-parse", "HEAD").trim() !== toolSha) {
      throw new Error(
        "The tool revision changed during measurement. Retry from a stable checkout.",
      );
    }
    const measuredDir = path.relative(root, cwd);
    const target = root === toolRoot ? measuredDir : path.join("<measured-checkout>", measuredDir);
    const reproduceArgs = [candidate.id, "--pairs", String(pairs)];
    if (values.options !== undefined) reproduceArgs.push("--options", values.options);
    if (Array.isArray(source)) {
      for (const preset of source) reproduceArgs.push("--preset", preset);
    } else if (values.config !== undefined) {
      reproduceArgs.push("--config", path.relative(cwd, path.join(root, source)));
    }
    if (target !== "") reproduceArgs.push("--dir", target);
    const reproduce = [command, ...reproduceArgs.map(shellArg)].join(" ");
    process.stdout.write(
      `${JSON.stringify({
        sha,
        ...(foreign ? { toolSha, toolDirty: toolDirty || hasTrackedChanges(toolRoot) } : {}),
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
    for (const { signal, handler } of signals) process.off(signal, handler);
    cleanup();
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

function hasTrackedChanges(root: string): boolean {
  return git(root, "status", "--porcelain=v1", "--untracked-files=no") !== "";
}

function treeSha(root: string): string {
  if (hasTrackedChanges(root)) {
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

async function runOxlint(cwd: string, args: string[]) {
  const result = await runCommandAsync(process.execPath, [oxlint, ...args], cwd);
  if (result.signal !== null) {
    throw new Error(`Oxlint was interrupted by ${result.signal}. Retry the measurement.`);
  }
  return result;
}

async function inspect(cwd: string, args: string[]): Promise<string> {
  const result = await runOxlint(cwd, args);
  if (result.status !== 0) {
    throw new Error(
      `Oxlint ${args[0]} failed. ${commandDetails(result)} Check the config and install the pinned tools with pnpm install --frozen-lockfile.`,
    );
  }
  return result.stdout;
}

async function effectiveConfig(cwd: string, config: string): Promise<Record<string, unknown>> {
  const printed = await inspect(cwd, ["--print-config", "-c", config]);
  return object(parseJson(printed, "Oxlint --print-config"));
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

async function sample(cwd: string, config: string, paths: string[], count: number, id: string) {
  const start = performance.now();
  const result = await runOxlint(cwd, [
    "--threads",
    "1",
    "--disable-nested-config",
    "-f",
    "json",
    "-c",
    config,
    "--",
    ...paths,
  ]);
  const ms = performance.now() - start;
  const { files, rules, diagnostics } = lintOutput(result, id);
  if (files !== count || typeof rules !== "number") {
    throw new Error(
      "Oxlint linted an unexpected scope. Check the tracked file paths and ignore patterns in --dir.",
    );
  }
  return { ms, scope: { rules, diagnostics: diagnostics.length } };
}

function shellArg(arg: string): string {
  return `'${arg.replaceAll("'", "'\\''")}'`;
}

await main().catch((error: unknown) => reportCliError("rule-timing", error));
