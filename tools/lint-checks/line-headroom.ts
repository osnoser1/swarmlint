import { lstat, readFile } from "node:fs/promises";
import path from "node:path";

import { parseOptions, singleLine } from "../diagnostic.ts";
import { gitFiles, runCommand } from "../git.ts";

const check = "swarmready-check(line-headroom)";
const usage = "node tools/lint-checks/line-headroom.ts [--base <ref>] [--max <lines>]";
const sourceExtension = /\.[cm]?[jt]sx?$/u;

async function configuredLimit(): Promise<number> {
  const preset = new URL("../../packages/swarmready/presets/node-cli.source.json", import.meta.url);
  const config = JSON.parse(await readFile(preset, "utf8")) as {
    rules: { "eslint/max-lines": [string, { max: number }] };
  };
  return config.rules["eslint/max-lines"][1].max;
}

function changedSources(root: string, base: string | undefined): string[] {
  const ref = base ?? "origin/main";
  const common = runCommand("git", ["merge-base", "--", "HEAD", ref], root);
  if (common.status !== 0) {
    if (base === undefined) return [];
    throw new Error(`No merge base for ${ref}. Fetch its history or pass an available --base ref.`);
  }
  const diff = runCommand(
    "git",
    [
      "diff",
      "--no-relative",
      "--name-only",
      "--no-renames",
      "--diff-filter=AMT",
      "-z",
      common.stdout.trim(),
      "--",
    ],
    root,
  );
  if (diff.status !== 0)
    throw new Error("Git could not list changed paths. Check git status and retry.");
  return [
    ...new Set([...diff.stdout.split("\0"), ...gitFiles(root, ["--others", "--exclude-standard"])]),
  ]
    .filter((file) => sourceExtension.test(file) && !file.startsWith("packages/swarmready/dist/"))
    .sort();
}

async function fileLines(file: string): Promise<number> {
  try {
    if (!(await lstat(file)).isFile()) return 0;
    const content = await readFile(file, "utf8");
    return content === ""
      ? 0
      : content.split(/\r\n|[\n\r\u2028\u2029]/u).length -
          Number(/[\n\r\u2028\u2029]$/u.test(content));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
}

async function main(): Promise<void> {
  const { values } = parseOptions(
    { options: { base: { type: "string" }, max: { type: "string" } } },
    usage,
  );
  const root = process.cwd();
  const files = changedSources(root, values.base);
  const limit = values.max === undefined ? await configuredLimit() : Number(values.max);
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new Error(`Set --max to a positive integer. Usage: ${usage}`);
  }
  for (const file of files) {
    const lines = await fileLines(path.join(root, file));
    if (lines >= Math.ceil(limit * 0.9)) {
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
