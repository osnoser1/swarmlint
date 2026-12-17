import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { type Reference, readMarkdown, resolveDocLink } from "../docs/markdown.ts";
import {
  inspectWorktreeCases,
  worktreeCaseCatalogPath,
  worktreeCaseLinkFix,
  isWorktreeCaseFragment,
} from "../docs/worktree-cases.ts";
import { gitFiles, repositoryRoot } from "../git.ts";

const markdown = /\.md$/iu;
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
    "upgrade v version view whoami why with"
  ).split(" "),
);
const scriptCommand =
  /^(?:\$\s+)?pnpm\s+(?:(?:--silent|-s)\s+)*(?:(?:--filter|-F)(?:=|\s+)("[^"]*"|'[^']*'|\S+)\s+)?(?:(?:--silent|-s)\s+)*(?:(run)\s+)?([\w][\w:.-]*)(?=\s|$)/u;

export function linkFix(
  file: string,
  value: string,
  files: Set<string>,
  {
    anchors,
    lines,
    caseAnchors,
  }: {
    anchors: (file: string) => Set<string> | undefined;
    lines?: (file: string) => number;
    caseAnchors?: () => ReadonlyMap<string, number>;
  },
): string | undefined {
  if (value.startsWith("["))
    return "Define the link label, use an inline Markdown link, or escape the opening bracket (\\[).";
  const resolved = resolveDocLink(file, value);
  if (resolved === undefined) return;
  const { target, fragment } = resolved;
  if (!files.has(target)) return "Update the link to an existing repository path.";
  if (fragment === undefined || fragment === "" || !markdown.test(target)) return;
  const caseLink =
    caseAnchors !== undefined &&
    target === worktreeCaseCatalogPath &&
    isWorktreeCaseFragment(fragment);
  // check.ts owns case links within the catalog. The lint check owns incoming links.
  if (caseLink && file === target) return;
  if (caseLink) return worktreeCaseLinkFix(fragment, caseAnchors());
  const lineAnchor = /^L([1-9]\d*)(?:-L([1-9]\d*))?$/u.exec(fragment);
  if (lineAnchor !== null && lines !== undefined) {
    const start = Number(lineAnchor[1]);
    const end = Number(lineAnchor[2] ?? lineAnchor[1]);
    return start <= end && end <= lines(target) ? undefined : `Use a line range within ${target}.`;
  }
  const available = anchors(target);
  const fragmentKey = fragment.toLowerCase();
  if (
    available !== undefined &&
    ![...available].some((anchor) => anchor.toLowerCase() === fragmentKey)
  ) {
    return available.size > 0
      ? `Use an existing anchor in ${target}, such as #${[...available][0]}.`
      : `Remove the fragment or add its heading to ${target}.`;
  }
  return undefined;
}

interface Manifest {
  name?: string;
  scripts?: Record<string, string>;
}

export function scriptFix(
  command: string,
  manifests: Map<string, Manifest>,
  files: Set<string>,
  options: { document?: string; workspacePatterns?: string[]; root?: string } = {},
): string | undefined {
  const { document = "README.md", root } = options;
  const tool = /^(?:\$\s+)?node\s+(?:\.\/)?(tools\/[\w./-]+\.ts)(?=\s|$)/u.exec(command)?.[1];
  if (tool !== undefined && !files.has(tool))
    return "Use an existing tool path relative to the repository root.";
  const parsed = parseScript(command);
  if (parsed === undefined) return;
  const { filter, explicit, script } = parsed;
  const matches =
    filter === undefined
      ? [nearestManifest(document, manifests)]
      : findManifests(filter, manifests, options.workspacePatterns ?? ["packages/*"]);
  if (matches.length > 1) return;
  const entry = matches[0];
  if (entry === undefined) return "Use a workspace package name or a literal ./workspace path.";
  const [file, info] = entry;
  const scripts = Object.keys(info?.scripts ?? {}).sort();
  if (explicit === undefined && hasBinary(file, script, files, root)) return;
  if (!scripts.includes(script)) {
    return scripts.length === 0
      ? `Define the script in ${file} or use pnpm exec <bin>.`
      : `Define it in ${file}, use one of: ${scripts.join(", ")}, or use pnpm exec <bin>.`;
  }
  return undefined;
}

function parseScript(command: string) {
  const [, selector, explicit, script] = scriptCommand.exec(command) ?? [];
  if (script === undefined || (explicit === undefined && builtins.has(script))) return;
  if (/^[A-Z][A-Z0-9_]*$/u.test(script)) return;
  const filter = selector?.replace(/^(["'])(.*)\1$/u, "$2");
  if (filter === "." || filter === "..") return;
  if (
    filter !== undefined &&
    (!/^(?:\.\/[\w./-]+|(?:@[\w.-]+\/)?[\w.-]+)$/u.test(filter) || filter.includes("..."))
  )
    return;
  return { filter, explicit, script };
}

function findManifests(
  filter: string,
  manifests: Map<string, Manifest>,
  workspacePatterns: string[],
) {
  return [...manifests]
    .filter(([file, info]) => {
      const directory = path.posix.dirname(file);
      return (
        info.name === filter ||
        info.name?.split("/").at(-1) === filter ||
        `./${directory}` === filter.replace(/\/$/u, "")
      );
    })
    .filter(([file]) => {
      const directory = path.posix.dirname(file);
      if (directory === ".") return true;
      return (
        workspacePatterns.some(
          (pattern) => !pattern.startsWith("!") && path.matchesGlob(directory, pattern),
        ) &&
        !workspacePatterns.some(
          (pattern) => pattern.startsWith("!") && path.matchesGlob(directory, pattern.slice(1)),
        )
      );
    });
}

function hasBinary(file: string, script: string, files: Set<string>, root?: string): boolean {
  for (let dir = path.posix.dirname(file); ; dir = path.posix.dirname(dir)) {
    const binary = path.posix.join(dir, "node_modules/.bin", script);
    if (files.has(binary) || (root !== undefined && existsSync(path.join(root, binary))))
      return true;
    if (dir === ".") return false;
  }
}

function nearestManifest(document: string, manifests: Map<string, Manifest>) {
  for (let directory = path.posix.dirname(document); ; directory = path.posix.dirname(directory)) {
    const file = path.posix.join(directory, "package.json");
    const manifest = manifests.get(file);
    if (manifest !== undefined || directory === ".") return [file, manifest] as const;
  }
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

export function checkDocs(root: string): string[] {
  const diagnostics: string[] = [];
  function report(file: string, { value, line }: Reference, fix: string | undefined): void {
    if (fix !== undefined) {
      diagnostics.push(
        `${file}:${line}: swarmready-lint(docs-links): ${JSON.stringify(value.trim())}. ${fix}`,
      );
    }
  }

  const paths = gitFiles(root, ["--cached", "--others", "--exclude-standard", "--deduplicate"]);
  const files = fileIndex(root, paths);
  const manifests = new Map<string, Manifest>();
  const documents = new Map<string, { source: string; parsed: ReturnType<typeof readMarkdown> }>();
  let caseAnchors: ReadonlyMap<string, number> | undefined;
  let workspacePatterns: string[] | undefined;
  const patterns = (): string[] => {
    if (workspacePatterns !== undefined) return workspacePatterns;
    const workspaceFile = path.join(root, "pnpm-workspace.yaml");
    if (!existsSync(workspaceFile)) return (workspacePatterns = []);
    const { parse } = createRequire(import.meta.url)("yaml") as typeof import("yaml");
    const workspace = parse(readFileSync(workspaceFile, "utf8")) as { packages?: string[] };
    return (workspacePatterns = workspace.packages ?? []);
  };
  const document = (pathname: string) => {
    const cached = documents.get(pathname);
    if (cached !== undefined) return cached;
    const source = readFileSync(path.join(root, pathname), "utf8");
    const entry = { source, parsed: readMarkdown(source) };
    documents.set(pathname, entry);
    return entry;
  };
  for (const file of paths.filter(
    (candidate) => /(?:^|\/)package\.json$/u.test(candidate) && files.has(candidate),
  )) {
    manifests.set(file, JSON.parse(readFileSync(path.join(root, file), "utf8")) as Manifest);
  }
  const candidates = paths.filter((file) => markdown.test(file) && files.has(file));
  for (const file of candidates) {
    const { links, commands } = document(file).parsed;
    for (const link of links)
      report(
        file,
        link,
        linkFix(file, link.value, files, {
          anchors: (target) => {
            const { anchors, uncertainAnchors } = document(target).parsed;
            return uncertainAnchors ? undefined : anchors;
          },
          caseAnchors: () => {
            const { source, parsed } = document(worktreeCaseCatalogPath);
            return (caseAnchors ??= inspectWorktreeCases(
              worktreeCaseCatalogPath,
              source,
              parsed,
            ).anchors);
          },
          lines: (target) => {
            const source = readFileSync(path.join(root, target), "utf8");
            return source === ""
              ? 0
              : source.split(/\r?\n/u).length - Number(source.endsWith("\n"));
          },
        }),
      );
    for (const command of commands)
      report(
        file,
        command,
        scriptFix(command.value.trim(), manifests, files, {
          document: file,
          get workspacePatterns() {
            return patterns();
          },
          root,
        }),
      );
  }
  return diagnostics;
}

if (import.meta.main) {
  const diagnostics = checkDocs(repositoryRoot());
  for (const diagnostic of diagnostics) console.error(diagnostic);
  if (diagnostics.length > 0) process.exitCode = 1;
}
