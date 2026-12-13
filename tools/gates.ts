import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

import { reportFailure } from "./diagnostic.ts";
import { repositoryRoot, runCommandAsync } from "./git.ts";

const gates = ["format:check", "lint", "typecheck", "test", "check"];
const lineLimit = 40;

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { json: { type: "boolean" } } });
  const started = performance.now();
  const root = repositoryRoot();
  const results = await Promise.all(
    gates.map(async (gate) => ({
      gate,
      ...(await runCommandAsync("pnpm", ["--silent", "run", gate], root)),
    })),
  );
  const failures = results.filter(({ status }) => status !== 0);
  if (failures.length === 0) {
    const elapsed = (performance.now() - started) / 1000;
    console.log(
      values.json === true
        ? JSON.stringify({ check: "gates", severity: "ok", elapsed })
        : `swarmready-check(gates): passed (${elapsed.toFixed(2)}s)`,
    );
    return;
  }

  const details: string[] = [];
  for (const { gate, stdout, stderr } of failures) {
    details.push(`swarmready-check(${gate}): failed`);
    const output = [stdout.trimEnd(), stderr.trimEnd()].filter(Boolean).join("\n");
    if (output === "") continue;
    const lines = output.split(/\r?\n/u);
    details.push(...lines.slice(0, lineLimit));
    if (lines.length > lineLimit) {
      const log = path.join(
        await mkdtemp(path.join(os.tmpdir(), "swarmready-gates-")),
        "output.log",
      );
      await writeFile(log, output);
      details.push(`… ${lines.length - lineLimit} more (full output: ${log})`);
    }
  }
  const commands = failures.map(({ gate }) =>
    gate === "format:check" ? "pnpm format" : `pnpm ${gate}`,
  );
  reportFailure(
    {
      check: "gates",
      problem: `${failures.length} gate(s) failed`,
      next: commands.join("; "),
      details,
    },
    values.json,
  );
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    reportFailure(
      { check: "gates", problem: String(error), next: "pnpm --silent gates" },
      process.argv.includes("--json"),
    );
  });
}
