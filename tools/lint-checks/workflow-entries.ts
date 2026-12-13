import { glob, readFile, stat } from "node:fs/promises";
import path from "node:path";

import { isMap, isScalar, isSeq, LineCounter, parseDocument } from "yaml";
import type { YAMLMap } from "yaml";

const builtins = new Set([
  "add",
  "audit",
  "dlx",
  "exec",
  "fetch",
  "install",
  "list",
  "outdated",
  "pack",
  "publish",
  "remove",
  "update",
]);
const shellSegments = /(?:'[^'\n]*'|"[^"\n]*"|\\.|[^'";&|\n])+/gu;
const commands =
  /^(?:(?:if|then|elif|else|do|command|exec|[A-Za-z_][\w]*=\S+)\s+)*(?<command>cd(?=\s|$)|pnpm\s+.+|(?:node|bash|sh)\s+["']?[\w./-]+\.(?:[cm]?js|[cm]?ts|sh)["']?(?=\s|$)|["']?\.\/[\w./-]+["']?(?=\s|$))/u;

const generatedDirectories = ["dist", "build", "out", "node_modules"];

function isGenerated(file: string): boolean {
  return path
    .dirname(file)
    .split(path.sep)
    .some((part) => generatedDirectories.includes(part));
}

interface Manifest {
  name?: string;
  scripts?: Record<string, string>;
}

async function manifest(directory: string): Promise<Manifest | undefined> {
  try {
    return JSON.parse(await readFile(path.join(directory, "package.json"), "utf8")) as Manifest;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function isFile(file: string): Promise<boolean> {
  return (await stat(file, { throwIfNoEntry: false }))?.isFile() ?? false;
}

function maps(value: unknown): YAMLMap[] {
  return isSeq(value) ? value.items.filter(isMap) : [];
}

async function pnpmFix(
  command: string,
  args: string[],
  directory: string,
  packages: Map<string, string>,
): Promise<string | undefined> {
  if (/(?:'[^']*\s[^']*'|"[^"]*\s[^"]*"|\\)/u.test(command)) return undefined;
  // Only inspect a single literal package selector and the explicit silent run form.
  let filter: string | undefined;
  if (args[0] === "--filter" || args[0] === "-F") {
    filter = args.splice(0, 2)[1] ?? "";
  } else if (args[0]?.startsWith("--filter=") === true) {
    filter = args[0].slice("--filter=".length);
    args.shift();
  } else if (args[0] === "--silent" && args[1] === "run") {
    args.shift();
  }
  if (args.some((arg) => arg.startsWith("-"))) return undefined;
  const explicit = args[0] === "run";
  const name = args[explicit ? 1 : 0];
  if (name === undefined || !/^[\w:-]+$/u.test(name)) return undefined;
  if (!explicit && builtins.has(name)) return undefined;
  const packageDir = filter === undefined ? directory : packages.get(filter);
  if (packageDir === undefined) {
    // pnpm selectors can match many packages. Only check literal package names.
    return undefined;
  }
  const pkg = await manifest(packageDir);
  if (!Object.hasOwn(pkg?.scripts ?? {}, name)) {
    return `package script "${name}" is missing. Add it to package.json in "${packageDir}" or call an existing script.`;
  }
  return undefined;
}

async function scriptFix(
  command: string,
  directory: string,
  packages: Map<string, string>,
): Promise<string | undefined> {
  const [tool, ...args] = command.replaceAll(/["']/gu, "").trim().split(/\s+/u);
  if (tool === "pnpm") return pnpmFix(command, args, directory, packages);
  const file = tool === "node" || tool === "bash" || tool === "sh" ? args[0] : tool;
  if (
    file !== undefined &&
    !isGenerated(file) &&
    !isGenerated(path.resolve(directory, file)) &&
    !(await isFile(path.resolve(directory, file)))
  ) {
    return `script "${file}" is missing from "${directory}". Restore it or update the run command to an existing script.`;
  }
  return undefined;
}

function nodes(
  document: ReturnType<typeof parseDocument>,
): { entry: YAMLMap; directory: unknown }[] {
  const jobs: unknown = document.get("jobs", true);
  if (!isMap(jobs)) {
    return maps(document.getIn(["runs", "steps"], true)).map((entry) => ({
      entry,
      directory: undefined,
    }));
  }
  return jobs.items.flatMap(({ value: job }) => {
    if (!isMap(job)) return [];
    const directory: unknown =
      job.getIn(["defaults", "run", "working-directory"]) ??
      document.getIn(["defaults", "run", "working-directory"]);
    return [
      { entry: job, directory },
      ...maps(job.get("steps", true)).map((entry) => ({ entry, directory })),
    ];
  });
}

async function usesFix(uses: string, root: string): Promise<string | undefined> {
  if (!uses.startsWith("./") || uses.includes("${{")) return undefined;
  const target = path.resolve(root, uses);
  if (isGenerated(`${uses}/action.yml`) || isGenerated(path.join(target, "action.yml")))
    return undefined;
  const exists = uses.startsWith("./.github/workflows/")
    ? await isFile(target)
    : (await isFile(path.join(target, "action.yml"))) ||
      (await isFile(path.join(target, "action.yaml")));
  return exists
    ? undefined
    : `local uses target "${uses}" is missing. Restore the workflow or action manifest, or update uses to an existing target.`;
}

async function runFixes(
  run: string,
  cwd: unknown,
  root: string,
  packages: Map<string, string>,
): Promise<Set<string>> {
  const fixes = new Set<string>();
  if (typeof cwd !== "string" || /[$~]/u.test(cwd) || path.isAbsolute(cwd)) return fixes;
  // A heredoc can contain arbitrary text that looks like commands.
  if (run.includes("<<")) return fixes;
  const directory = path.resolve(root, cwd);
  if (isGenerated(path.join(directory, "package.json"))) return fixes;
  for (const [segment] of run.replaceAll("\\\n", "").matchAll(shellSegments)) {
    const command = commands.exec(segment.trim())?.groups?.command;
    if (command === "cd") break;
    if (command === undefined || command.includes("${{")) continue;
    const fix = await scriptFix(command, directory, packages);
    if (fix !== undefined) fixes.add(fix);
  }
  return fixes;
}

export async function checkWorkflowEntries(root: string): Promise<string[]> {
  const files = (
    await Array.fromAsync(
      glob(
        [".github/workflows/*.{yml,yaml}", ".github/**/action.{yml,yaml}", "**/action.{yml,yaml}"],
        {
          cwd: root,
          exclude: [...generatedDirectories.map((name) => `**/${name}`), "**/.git"],
        },
      ),
    )
  ).sort();
  const packages = new Map<string, string>();
  for await (const file of glob(["package.json", "packages/*/package.json"], { cwd: root })) {
    const directory = path.dirname(path.join(root, file));
    const name = (await manifest(directory))?.name;
    if (name !== undefined) packages.set(name, directory);
  }

  const errors: string[] = [];
  for (const file of files) {
    const lines = new LineCounter();
    const doc = parseDocument(await readFile(path.join(root, file), "utf8"), {
      lineCounter: lines,
    });
    for (const error of doc.errors) {
      errors.push(
        `${file}:${lines.linePos(error.pos[0]).line}: Invalid YAML (${error.code}). Correct the YAML syntax and run node tools/lint-checks/workflow-entries.ts.`,
      );
    }
    if (doc.errors.length > 0) continue;
    for (const { entry, directory } of nodes(doc)) {
      const uses: unknown = entry.get("uses", true);
      if (isScalar(uses) && typeof uses.value === "string") {
        const fix = await usesFix(uses.value, root);
        if (fix !== undefined)
          errors.push(`${file}:${lines.linePos(uses.range?.[0] ?? 0).line}: ${fix}`);
      }
      const run: unknown = entry.get("run", true);
      if (!isScalar(run) || typeof run.value !== "string") continue;
      const cwd: unknown = entry.get("working-directory") ?? directory ?? ".";
      const location = `${file}:${lines.linePos(run.range?.[0] ?? 0).line}`;
      for (const fix of await runFixes(run.value, cwd, root, packages))
        errors.push(`${location}: ${fix.replaceAll(root + path.sep, "").replaceAll(root, ".")}`);
    }
  }
  return errors;
}

if (import.meta.main) {
  try {
    const errors = await checkWorkflowEntries(process.cwd());
    for (const error of errors) console.error(error);
    process.exitCode = errors.length > 0 ? 1 : 0;
  } catch (error) {
    console.error(
      `tools/lint-checks/workflow-entries.ts:1: ${String(error).replaceAll(/\s+/gu, " ")}. Fix the reported file and rerun node tools/lint-checks/workflow-entries.ts from the repository root.`,
    );
    process.exitCode = 1;
  }
}
