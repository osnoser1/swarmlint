import { accessSync, constants, existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

import { runCommandAsync } from "../../tools/git.ts";

function targets(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (typeof value !== "object" || value === null) return [];
  return Object.values(value).flatMap(targets);
}

// Gate every compiled bin and export, plus native-*probe.ts files that reach
// shared helpers no entry uses yet.
export function nativeEntries(dir: string): string[] {
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
    bin?: unknown;
    exports?: unknown;
  };
  const entries = new Set<string>();
  for (const target of [...targets(manifest.bin), ...targets(manifest.exports)]) {
    const match = /^\.\/dist\/(.+)\.js$/u.exec(target);
    if (match !== null) entries.add("src/" + match[1] + ".ts");
  }
  for (const name of readdirSync(dir)) if (/^native-.*probe\.ts$/u.test(name)) entries.add(name);
  return [...entries].sort();
}

// pnpm can restore scriptc from its side-effects cache without rerunning the
// postinstall that marks these compiler helpers executable.
export function scriptcProblems(dir: string): { compiler: string; problems: string[] } {
  const bin = join(
    dirname(createRequire(join(dir, "package.json")).resolve("scriptc/package.json")),
    "bin",
  );
  const compiler = join(bin, "scriptc.exe");
  let manifest: { ts7?: string; tsc_ts?: string; llvm_package?: string };
  try {
    manifest = JSON.parse(readFileSync(compiler + ".json", "utf8")) as typeof manifest;
  } catch {
    return { compiler, problems: ["scriptc is not installed. Run pnpm rebuild scriptc"] };
  }
  const helpers = [compiler, manifest.ts7, manifest.tsc_ts];
  if (manifest.llvm_package !== undefined)
    for (const tool of ["scriptc-llvm-codegen", "scriptc-comptime"])
      helpers.push(join(manifest.llvm_package, "bin", tool));
  const problems: string[] = [];
  for (const helper of helpers) {
    if (helper === undefined) continue;
    const path = resolve(bin, helper);
    try {
      accessSync(path, constants.X_OK);
    } catch {
      problems.push(path + " is not executable. Run pnpm rebuild scriptc");
    }
  }
  return { compiler, problems };
}

if (import.meta.main) {
  const dir = import.meta.dirname;
  const { compiler, problems } = scriptcProblems(dir);
  const entries = nativeEntries(dir);
  for (const entry of entries)
    if (!existsSync(join(dir, entry)))
      problems.push(
        entry + " has no source for its package.json target. Add it or fix the target.",
      );
  if (problems.length === 0) {
    const flags = ["--node-islands", "off", "--fail-on", "divergences"];
    const results = await Promise.all(
      entries.map((entry) => runCommandAsync(compiler, ["coverage", entry, ...flags], dir)),
    );
    for (const [index, result] of results.entries()) {
      if (result.status === 0) continue;
      const entry = entries[index] ?? "";
      const output = (result.stdout + result.stderr).trim().split("\n");
      const findings = output.filter((line) => /^\s*(?:×|at |hint:)/u.test(line));
      problems.push(
        [
          entry +
            " fails native coverage. Reproduce: pnpm --filter @swarm-ax/swarmready-tools exec scriptc coverage " +
            entry +
            " " +
            flags.join(" "),
          ...(findings.length > 0 ? findings : output),
        ].join("\n"),
      );
    }
  }
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) process.exitCode = 1;
}
