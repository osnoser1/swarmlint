import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { type Reference, readMarkdown } from "../docs/markdown.ts";
import { gitFiles, repositoryRoot, runCommand } from "../git.ts";

const markdown = /\.md$/iu;
const builtin =
  /^(?:add|audit|ci|config|dedupe|dlx|exec|fetch|help|import|init|install|link|list|outdated|pack|patch|publish|rebuild|remove|setup|store|unlink|update|why)$/u;
const scriptCommand =
  /^(?:\$\s+)?pnpm\s+(?:(?:--silent|-s)\s+)*(?:(?:--filter|-F)(?:=|\s+)(\S+)\s+)?(?:(?:--silent|-s)\s+)*(?:(run)\s+)?([\w][\w:.-]*)(?=\s|$)/u;

function linkFix(
  file: string,
  value: string,
  files: Set<string>,
  anchors: (file: string) => Set<string>,
): string | undefined {
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/iu.test(value)) return;
  if (value.startsWith("[")) return "Define the link label or use an inline Markdown link.";
  const [raw = "", fragment] = value.split(/#(.*)/su);
  const decoded = decode(raw.split("?")[0] ?? "");
  const target =
    decoded === ""
      ? file
      : path.posix
          .normalize(
            decoded.startsWith("/")
              ? decoded.slice(1)
              : path.posix.join(path.posix.dirname(file), decoded),
          )
          .replace(/\/$/u, "");
  if (!files.has(target)) return "Update the link to an existing repository path.";
  if (fragment === undefined || fragment === "" || !markdown.test(target)) return;
  const available = anchors(target);
  if (!available.has(decode(fragment))) {
    return available.size > 0
      ? `Use an existing anchor in ${target}, such as #${[...available][0]}.`
      : `Remove the fragment or add its heading to ${target}.`;
  }
  return undefined;
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

interface Manifest {
  name?: string;
  scripts?: Record<string, string>;
}

function scriptFix(
  command: string,
  manifests: Map<string, Manifest>,
  files: Set<string>,
): string | undefined {
  const tool = /^(?:\$\s+)?node\s+(?:\.\/)?(tools\/[\w./-]+\.ts)(?=\s|$)/u.exec(command)?.[1];
  if (tool !== undefined && !files.has(tool))
    return "Use an existing tool path relative to the repository root.";
  const [, filter, explicit, script] = scriptCommand.exec(command) ?? [];
  if (script === undefined || (explicit === undefined && builtin.test(script))) return;
  const entry =
    filter === undefined
      ? (["package.json", manifests.get("package.json")] as const)
      : [...manifests].find(
          ([file, info]) => info.name === filter || `./${path.posix.dirname(file)}` === filter,
        );
  if (entry === undefined) return "Use a workspace package name or a literal ./workspace path.";
  const [file, info] = entry;
  const scripts = Object.keys(info?.scripts ?? {}).sort();
  if (!scripts.includes(script)) {
    return scripts.length === 0
      ? `Define the script in ${file}.`
      : `Define it in ${file} or use one of: ${scripts.join(", ")}.`;
  }
  return undefined;
}

function report(file: string, { value, line }: Reference, fix: string | undefined): void {
  if (fix === undefined) return;
  console.error(
    `${file}:${line}: swarmready-lint(docs-links): ${JSON.stringify(value.trim())}. ${fix}`,
  );
  process.exitCode = 1;
}

function changedMarkdown(root: string, base: string | undefined, files: string[]): string[] {
  if (base === undefined || base === "") return files;
  const diff = runCommand(
    "git",
    ["diff", "--name-only", "-z", "--end-of-options", base, "--"],
    root,
  );
  if (diff.status !== 0)
    throw new Error(
      "Set SWARMREADY_DOCS_BASE to an available Git commit or unset it for a full scan.",
    );
  const changed = new Set([
    ...diff.stdout.split("\0").filter(Boolean),
    ...gitFiles(root, ["--others", "--exclude-standard"]),
  ]);
  if (
    [...changed].some(
      (file) => /(?:^|\/)package\.json$/u.test(file) || !existsSync(path.join(root, file)),
    )
  )
    return files;
  return files.filter((file) => changed.has(file) || /(?:^|\/)(?:README|AGENTS)\.md$/u.test(file));
}

function fileIndex(root: string, paths: string[]): Set<string> {
  const files = new Set(["."]);
  for (const file of paths) {
    if (!existsSync(path.join(root, file))) continue;
    for (let entry = file; !files.has(entry); entry = path.posix.dirname(entry)) {
      files.add(entry);
    }
  }
  return files;
}

function main(): void {
  const root = repositoryRoot();
  const paths = gitFiles(root, ["--cached", "--others", "--exclude-standard", "--deduplicate"]);
  const files = fileIndex(root, paths);
  const manifests = new Map<string, Manifest>();
  const documents = new Map<string, ReturnType<typeof readMarkdown>>();
  const document = (pathname: string): ReturnType<typeof readMarkdown> => {
    const parsed =
      documents.get(pathname) ?? readMarkdown(readFileSync(path.join(root, pathname), "utf8"));
    documents.set(pathname, parsed);
    return parsed;
  };
  for (const file of paths.filter(
    (candidate) => /(?:^|\/)package\.json$/u.test(candidate) && files.has(candidate),
  )) {
    manifests.set(file, JSON.parse(readFileSync(path.join(root, file), "utf8")) as Manifest);
  }
  const candidates = paths.filter((file) => markdown.test(file) && files.has(file));
  for (const file of changedMarkdown(root, process.env["SWARMREADY_DOCS_BASE"], candidates)) {
    const { links, commands } = document(file);
    for (const link of links)
      report(
        file,
        link,
        linkFix(file, link.value, files, (target) => document(target).anchors),
      );
    for (const command of commands)
      report(file, command, scriptFix(command.value.trim(), manifests, files));
  }
}

if (import.meta.main) main();
