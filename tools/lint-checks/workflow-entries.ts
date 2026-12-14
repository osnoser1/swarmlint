import { glob, readFile, stat } from "node:fs/promises";
import path from "node:path";

import { isMap, isScalar, isSeq, LineCounter, parseDocument } from "yaml";
import type { YAMLMap } from "yaml";

// Commands and aliases from pnpm 12 help.
const builtins = new Set(
  (
    "access add adduser approve approve-builds audit bin bugs cache cat-file cat-index catalog " +
    "change ci clean clean-install completion c config create dedupe deploy deprecate dist-tag dist-tags dislink " +
    "dlx docs doctor edit env exec fetch find find-hash fund get " +
    "help home ic ignored-builds issues import info init install i install-clean install-test it lane licenses licences " +
    "link ln list ll la ls login logout m multi outdated owner owners pack pack-app " +
    "patch patch-commit patch-remove peers permissions ping pipeline pkg pm prefix profile " +
    "prune publish purge rb rebuild recursive remove repo restart rm root " +
    "run run-script runtime rt s sbom se search self-update set set-script setup shim " +
    "show ss stage star stars start stop store t tasks team test " +
    "token tst un undeprecate uni uninstall unlink unpublish unstar up update " +
    "upgrade v version view whoami why with x"
  ).split(" "),
);
const shellSegments = /(?:'[^'\n]*'|"[^"\n]*"|\\.|[^'";&|\n])+/gu;
const commands =
  /^(?:(?:if|then|elif|else|do|command|exec|[A-Za-z_][\w]*=\S+)\s+)*(?<command>(?:cd|pushd|popd)(?=\s|$)|pnpm\s+.+|(?:node|bash|sh)\s+["']?[\w./-]+\.(?:[cm]?js|[cm]?ts|sh)["']?(?=\s|$)|["']?\.\/[\w./-]+["']?(?=\s|$))/u;

const quotedShellText = /'[^'\n]*'|"[^"\n]*"|\\./gu;
const dynamicDirectory = /(?<![<>])\(|^\{(?=\s|$)/u;
const downloadOrExtract = /(?:^|[\s(/])(?:curl|wget|tar|unzip|gh\s+release\s+download)(?=\s|$)/u;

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

async function packageFix(
  name: string,
  explicit: boolean,
  packageDir: string,
  root: string,
): Promise<string | undefined> {
  if (path.relative(root, packageDir).startsWith("..")) return undefined;
  let manifestDir = packageDir;
  let pkg = await manifest(manifestDir);
  while (
    pkg === undefined &&
    manifestDir !== root &&
    !path.relative(root, manifestDir).startsWith("..")
  ) {
    manifestDir = path.dirname(manifestDir);
    pkg = await manifest(manifestDir);
  }
  if (pkg === undefined) return undefined;
  if (!explicit && !Object.hasOwn(pkg.scripts ?? {}, name)) {
    let binDir = packageDir;
    for (;;) {
      if (await isFile(path.join(binDir, "node_modules/.bin", name))) return undefined;
      if (binDir === root || path.relative(root, binDir).startsWith("..")) break;
      binDir = path.dirname(binDir);
    }
  }
  if (!Object.hasOwn(pkg.scripts ?? {}, name)) {
    return `package script "${name}" is missing. Add it to package.json in "${manifestDir}" or call an existing script.`;
  }
  return undefined;
}

async function pnpmFix(
  command: string,
  args: string[],
  { directory, root }: { directory: string; root: string },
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
  return packageFix(name, explicit, packageDir, root);
}

async function scriptFix(
  command: string,
  { directory, root }: { directory: string; root: string },
  packages: Map<string, string>,
  earlier: string[],
): Promise<string | undefined> {
  const [tool, ...args] = command.replaceAll(/["']/gu, "").trim().split(/\s+/u);
  if (tool === "pnpm") return pnpmFix(command, args, { directory, root }, packages);
  const file = tool === "node" || tool === "bash" || tool === "sh" ? args[0] : tool;
  if (
    file !== undefined &&
    !path.isAbsolute(file) &&
    !isGenerated(path.relative(root, path.resolve(directory, file))) &&
    !earlier.some(
      (segment) =>
        segment.split(/[\s;&|<>]+/u).some((token) => token.replaceAll(/["']/gu, "") === file) ||
        downloadOrExtract.test(segment),
    ) &&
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
  if (isGenerated(path.relative(root, path.join(target, "action.yml")))) return undefined;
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
  if (run.includes("<<") || /'[^']*\n[^']*'|"[^"]*\n[^"]*"/u.test(run)) return fixes;
  const directory = path.resolve(root, cwd);
  if (isGenerated(path.join(path.relative(root, directory), "package.json"))) return fixes;
  if ((await stat(directory, { throwIfNoEntry: false }))?.isDirectory() !== true) return fixes;
  const safeRun = run.replaceAll(/[^\n;&|]+\|\|\s*true(?=\s*(?:[;&|\n]|$))/gu, "");
  const segments = [...safeRun.replaceAll("\\\n", "").matchAll(shellSegments)].map(([raw]) => {
    const segment = raw.trim();
    return { segment, command: commands.exec(segment)?.groups?.command };
  });
  if (
    segments.some(
      ({ segment, command }) =>
        command === "cd" ||
        command === "pushd" ||
        command === "popd" ||
        dynamicDirectory.test(segment.replaceAll(quotedShellText, '""')),
    )
  )
    return fixes;
  const earlier: string[] = [];
  for (const { segment, command } of segments) {
    if (command !== undefined && !command.includes("${{")) {
      const fix = await scriptFix(command, { directory, root }, packages, earlier);
      if (fix !== undefined) fixes.add(fix);
    }
    earlier.push(segment);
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
