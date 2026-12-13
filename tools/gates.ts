import { mkdtemp, readdir, stat, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { parseOptions, printReport, reportCliError } from "./diagnostic.ts";
import { repositoryRoot, runCommandAsync } from "./git.ts";

const cheapGates = ["format:check", "lint", "typecheck", "check"];
const timeout = 10 * 60 * 1000;
const lineLimit = 40;
const logPrefix = "swarmready-gates-";
const logLifetime = 24 * 60 * 60 * 1000;

async function cleanLogs(temp: string) {
  const cutoff = Date.now() - logLifetime;
  const entries = await readdir(temp, { withFileTypes: true });
  await Promise.allSettled(
    entries
      .filter(
        (entry) => entry.isDirectory() && /^swarmready-gates-[a-zA-Z0-9]{6}$/u.test(entry.name),
      )
      .map(async ({ name }) => {
        const directory = path.join(temp, name);
        if ((await stat(directory)).mtimeMs < cutoff)
          await rm(directory, { recursive: true, force: true });
      }),
  );
}

function failureDetails(check: string, stdout: string, stderr: string) {
  const output = [stdout.trimEnd(), stderr.trimEnd()].filter(Boolean).join("\n");
  const lines = output === "" ? [] : output.split(/\r?\n/u);
  const summary =
    check === "test" ? lines.findLastIndex((line) => line.startsWith("✖ failing tests:")) : -1;
  const maxStart = lines.length - lineLimit;
  const details = maxStart <= 0 ? lines : lines.slice(Math.max(summary, maxStart));
  return { output, details, truncated: lines.length - details.length };
}

async function main(): Promise<void> {
  const { values } = parseOptions(
    { options: { json: { type: "boolean" } } },
    "pnpm --silent gates [--json]",
  );
  const json = values.json === true;
  const started = performance.now();
  const root = repositoryRoot();
  const temp = os.tmpdir();
  await cleanLogs(temp).catch(() => {});
  const run = async (check: string) => ({
    check,
    ...(await runCommandAsync("pnpm", ["--silent", "run", check], root, timeout)),
  });

  const results = await Promise.all(cheapGates.map(run));
  const skipTest = results.some(({ status }) => status !== 0);
  if (!skipTest) results.push(await run("test"));

  let logDir: string | undefined;
  let exitCode = 0;
  const commands: string[] = [];
  for (const { check, status, stdout, stderr, executionError } of results) {
    if (status === 0) {
      if (json) printReport({ check, severity: "ok" }, json);
      if (check === "check" && stderr.trim() !== "") console.error(stderr.trimEnd());
      continue;
    }

    exitCode = Math.max(exitCode, executionError ? 2 : 1);
    const { output, details, truncated } = failureDetails(check, stdout, stderr);
    let log: string | undefined;
    if (truncated > 0) {
      logDir ??= await mkdtemp(path.join(temp, logPrefix));
      log = path.join(logDir, `${check.replaceAll(":", "-")}.log`);
      await writeFile(log, output);
    }
    const next = check === "format:check" && !executionError ? "pnpm format" : `pnpm ${check}`;
    commands.push(next);
    printReport(
      {
        check,
        severity: "error",
        problem: "failed",
        details,
        truncated,
        ...(log === undefined ? {} : { log }),
        ...(json ? { next } : {}),
      },
      json,
    );
  }
  if (skipTest)
    printReport(
      { check: "test", severity: "skipped", problem: "skipped because a prerequisite gate failed" },
      json,
    );
  if (!json && exitCode === 0) {
    console.log(
      `swarmready-check(gates): passed (${((performance.now() - started) / 1000).toFixed(2)}s)`,
    );
  }
  if (!json && commands.length > 0) console.error(`Next: ${commands.join("; ")}`);
  process.exitCode = exitCode;
}

if (import.meta.main) {
  await main().catch((error: unknown) => reportCliError("gates", error));
}
