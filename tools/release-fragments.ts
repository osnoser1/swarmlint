import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { parseOptions, reportCliError } from "./diagnostic.ts";
import { gitFiles, repositoryRoot, runCommand } from "./git.ts";
import { changesBuildInput } from "./release-inputs.ts";

const directory = "changes/";
const fragmentPath = /^changes\/[a-z0-9]+(?:-[a-z0-9]+)*\.md$/u;
const packageDir = "packages/swarmready/";
const manifest = `${packageDir}package.json`;
const changelog = "CHANGELOG.md";
const configFile = "release-fragments.json";
const defaultGuardedPaths = [
  packageDir,
  "LICENSE",
  "tools/package-assets.ts",
  "tsconfig.json",
  "pnpm-workspace.yaml",
  ".nvmrc",
  ".npmrc",
  ".pnpmfile.cjs",
  ".pnpmfile.mjs",
  ".gitattributes",
  ".github/workflows/release.yml",
  configFile,
];
const levels = ["patch", "minor", "major"];
const sections = ["Added", "Changed", "Deprecated", "Removed", "Fixed", "Security"];
const addCommand = "pnpm changes:add <bump> <section> <summary>";
const usage =
  "node tools/release-fragments.ts [--base <commit> | --prepare | --add <bump> <section> <summary>]";
const fragmentHelp = `Run ${addCommand}. See RELEASING.md.`;

type Read = (file: string) => string;

interface Fragment {
  file: string;
  level: number;
  section: string;
  bullets: string[];
}

function git(root: string, args: string[]): string {
  const result = runCommand("git", args, root);
  if (result.status !== 0)
    throw new Error(`git ${args[0]} failed. Fetch the PR base and retry ${usage}.`);
  return result.stdout;
}

function paths(output: string): string[] {
  return output.split("\0").filter(Boolean).sort();
}

function worktreeReader(root: string): Read {
  return (file) => {
    const location = path.join(root, file);
    const stat = lstatSync(location);
    if (!stat.isFile() || (stat.mode & 0o111) !== 0)
      throw new Error(`${file}: use a regular, non-executable file.`);
    return readFileSync(location, "utf8");
  };
}

function parseFragment(file: string, content: string): Fragment {
  const match = /^---\nbump: (patch|minor|major|skip)\nsection: ([A-Za-z]+)\n---\n([\s\S]*)$/u.exec(
    content.replaceAll("\r\n", "\n"),
  );
  const bump = match?.[1] ?? "";
  const section = match?.[2] ?? "";
  const body = match?.[3]?.trim() ?? "";
  if (!fragmentPath.test(file) || !sections.includes(section) || body === "")
    throw new Error(`${file}: invalid change fragment. ${fragmentHelp}`);
  if (bump === "skip") {
    if (wordCount(body) < 3)
      throw new Error(`${file}: explain the skip in at least three words. ${fragmentHelp}`);
    return { file, level: -1, section, bullets: [] };
  }
  const bullets = body
    .split("\n")
    .map((line) => line.trimEnd())
    .filter(Boolean);
  if (
    bullets.some(
      (line) =>
        !line.startsWith("- ") ||
        line.includes("<!--") ||
        placeholderBullet(line) ||
        wordCount(line) < 3,
    )
  )
    throw new Error(
      `${file}: write changelog bullets with at least three meaningful words, without placeholders or HTML tags. ${fragmentHelp}`,
    );
  return { file, level: levels.indexOf(bump), section, bullets };
}

function placeholderBullet(line: string): boolean {
  const text = line.slice(2).replaceAll(/\s+/gu, " ").trim();
  const outsideCode = text.replaceAll(/(`+).*?\1/gu, "");
  const tokens = text.split(" ");
  return (
    /\b(?:TODO|TBD|FIXME|XXX)\b/iu.test(text) ||
    text.startsWith("...") ||
    (tokens.every((token) => token.length === 1) && new Set(tokens).size === 1) ||
    /<\/?[a-z][a-z0-9-]*(?:\s[^<>]*?)?\s*\/?>/iu.test(outsideCode)
  );
}

function wordCount(text: string): number {
  return text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
}

function fragments(files: string[], read: Read): Fragment[] {
  return files.sort().map((file) => parseFragment(file, read(file)));
}

function add(root: string, [bump, section, summary, ...extra]: string[]) {
  if (bump === undefined || section === undefined || summary === undefined || extra.length > 0)
    throw new Error(fragmentHelp);
  const branch = git(root, ["branch", "--show-current"]).trim().toLowerCase();
  const slug = branch
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .slice(0, 60)
    .replaceAll(/^-|-$/gu, "");
  const file = `${directory}${slug === "" ? "change" : slug}-${randomUUID()}.md`;
  const body =
    bump === "skip"
      ? summary.trim()
      : summary
          .trim()
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean)
          .map((line) => `- ${line}`)
          .join("\n");
  const content = `---\nbump: ${bump}\nsection: ${section}\n---\n\n${body}\n`;
  parseFragment(file, content);
  mkdirSync(path.join(root, directory), { recursive: true });
  writeFileSync(path.join(root, file), content, { flag: "wx" });
  console.log(file);
}

function bumpedVersion(version: string, level: number): string {
  const index = version.startsWith("0.") && level === 2 ? 1 : 2 - level;
  const parts = version.split(".").map(Number);
  const current = parts[index];
  if (
    !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.test(version) ||
    !parts.every(Number.isSafeInteger) ||
    current === undefined ||
    current >= Number.MAX_SAFE_INTEGER
  )
    throw new Error(`${manifest}: use a stable X.Y.Z version before preparing a release.`);
  return parts
    .map((part, position) => (position < index ? part : position === index ? part + 1 : 0))
    .join(".");
}

function releaseFiles(pending: Fragment[], read: Read) {
  const level = Math.max(-1, ...pending.map((fragment) => fragment.level));
  if (level < 0) throw new Error(`No releasable fragments. ${fragmentHelp}`);
  const previous = read(changelog);
  const title = "# Changelog\n";
  if (!previous.startsWith(title))
    throw new Error(`${changelog}: restore the '# Changelog' heading before preparing a release.`);
  const pkg = JSON.parse(read(manifest)) as { version: string };
  const version = bumpedVersion(pkg.version, level);
  const entries = sections.flatMap((section) => {
    const bullets = pending
      .filter((fragment) => fragment.level >= 0 && fragment.section === section)
      .flatMap((fragment) => fragment.bullets);
    return bullets.length === 0 ? [] : [`### ${section}\n\n${bullets.join("\n")}`];
  });
  pkg.version = version;
  return {
    version,
    files: {
      [manifest]: `${JSON.stringify(pkg, null, 2)}\n`,
      [changelog]: `${title}\n## ${version}\n\n${entries.join("\n\n").replaceAll(/ +$/gmu, "")}\n${previous.slice(title.length)}`,
    },
  };
}

function checkRelease(
  root: string,
  refs: { base: string; tip: string },
  changed: string[],
  read: Read,
) {
  const baseRead = (file: string) => git(root, ["show", `${refs.base}:${file}`]);
  const pending = paths(git(root, ["ls-tree", "-rz", "--name-only", refs.base, "--", directory]));
  const tracked = new Set(gitFiles(root, ["--", directory]));
  const consumed = pending.filter((file) => !tracked.has(file));
  const expected = [manifest, changelog, ...consumed].sort();
  const extra = changed.filter((file) => !expected.includes(file));
  if (extra.length > 0)
    throw new Error(
      `${extra.join(", ")}: unexpected file(s) in release PR. Release PRs may contain only generated release files. Run node tools/release-fragments.ts --prepare.`,
    );
  const missingGenerated = [manifest, changelog].find(
    (file) => expected.includes(file) && !changed.includes(file),
  );
  if (missingGenerated !== undefined)
    throw new Error(
      `${missingGenerated}: does not match the generated release. Run node tools/release-fragments.ts --prepare.`,
    );
  if (changed.join("\0") === expected.join("\0")) {
    const notes = fragments(consumed, baseRead);
    if (notes.some(({ level }) => level >= 0)) {
      const release = releaseFiles(notes, baseRead);
      const mismatch = Object.entries(release.files).find(
        ([file, content]) => read(file) !== content,
      );
      if (mismatch === undefined) {
        if (refs.base === refs.tip && consumed.length === pending.length) return;
        throw new Error(
          "The base advanced. Regenerate the release from current main with node tools/release-fragments.ts --prepare.",
        );
      }
      throw new Error(
        `${mismatch[0]}: does not match the generated release. Run node tools/release-fragments.ts --prepare.`,
      );
    }
  }
  throw new Error(
    `Release PR does not match the generated release. Run node tools/release-fragments.ts --prepare.`,
  );
}

function parseGuardedPaths(content: string): string[] {
  try {
    const config = JSON.parse(content) as { guarded_paths?: unknown } | null;
    const entries = config?.guarded_paths;
    if (
      Array.isArray(entries) &&
      entries.every(
        (entry): entry is string =>
          typeof entry === "string" &&
          /^(?:[\w.-]+\/)*[\w.-]+\/?$/u.test(entry) &&
          !entry.split("/").some((part) => part === "." || part === ".."),
      )
    )
      return entries;
  } catch {
    // Share the repair message with invalid path entries.
  }
  throw new Error(
    `${configFile}: set guarded_paths to an array of repository-relative files or directories ending in /.`,
  );
}

function rootInputChanged(root: string, base: string, file: string, read: Read): boolean {
  const entry = git(root, ["ls-tree", base, "--", file]);
  if (!entry.startsWith("100644 ")) return true;
  try {
    return changesBuildInput(file, git(root, ["show", `${base}:${file}`]), read(file));
  } catch {
    return true;
  }
}

function guardedPath(
  root: string,
  base: string,
  changed: string[],
  read: Read,
): string | undefined {
  const config = runCommand("git", ["show", `${base}:${configFile}`], root);
  const extra = config.status === 0 ? parseGuardedPaths(config.stdout) : [];
  return changed.find(
    (file) =>
      [...defaultGuardedPaths, ...extra].some((guarded) =>
        guarded.endsWith("/") ? file.startsWith(guarded) : file === guarded,
      ) ||
      ((file === "package.json" || file === "pnpm-lock.yaml") &&
        rootInputChanged(root, base, file, read)),
  );
}

function check(root: string, ref: string, read: Read) {
  if (ref === "HEAD^1") {
    const parents = git(root, ["rev-list", "--parents", "-n", "1", "HEAD"]).trim().split(/\s+/u);
    if (parents.length !== 3)
      throw new Error(
        "Expected checkout refs/pull/N/merge with enough depth, or pass --base <ref> explicitly.",
      );
  }
  const tip = git(root, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]).trim();
  const base = git(root, ["merge-base", tip, "HEAD"]).trim();
  const diff = ["diff", "--no-renames", "--name-only", "-z"];
  const changed = paths(git(root, [...diff, base, "--"]));
  const untracked = () => paths(git(root, ["ls-files", "-z", "--others", "--exclude-standard"]));
  const version = (content: string) => (JSON.parse(content) as { version: string }).version;
  const versionEdited =
    changed.includes(manifest) &&
    version(read(manifest)) !== version(git(root, ["show", `${base}:${manifest}`]));
  const edited = changed.includes(changelog) ? changelog : versionEdited ? manifest : undefined;
  if (edited !== undefined) {
    checkRelease(root, { base, tip }, [...new Set([...changed, ...untracked()])].sort(), read);
    return;
  }
  const removed = paths(git(root, [...diff, "--diff-filter=D", base, "--", directory]));
  if (removed.length > 0)
    throw new Error(
      `${removed[0]}: restore pending fragments with git restore --source=${base} --staged --worktree -- ${removed[0]}.`,
    );
  const updated = changed.filter((file) => file.startsWith(directory));
  const added = new Set(paths(git(root, [...diff, "--diff-filter=A", base, "--", directory])));
  for (const file of updated) {
    if (added.has(file)) {
      parseFragment(file, read(file));
      continue;
    }
    throw new Error(
      `${file}: pending fragment edited. Restore it with git restore --source=${base} --staged --worktree -- ${file} and run ${addCommand} for this PR.`,
    );
  }
  const unstagedFiles = untracked();
  if (changed.includes(configFile) && gitFiles(root, ["--", configFile]).includes(configFile))
    parseGuardedPaths(read(configFile));
  if (added.size > 0) return;
  const guarded = guardedPath(root, base, [...changed, ...unstagedFiles], read);
  if (guarded === undefined) return;
  const unstaged = unstagedFiles.find((file) => fragmentPath.test(file));
  if (unstaged !== undefined)
    throw new Error(`${unstaged}: unstaged change fragment. Stage it with git add -- ${unstaged}.`);
  throw new Error(`${guarded}: missing change fragment. ${fragmentHelp}`);
}

function prepare(root: string, read: Read) {
  if (git(root, ["status", "--porcelain"]) !== "")
    throw new Error("Use a clean checkout of the release base before running --prepare.");
  const pending = fragments(gitFiles(root, ["--", directory]), read);
  const release = releaseFiles(pending, read);
  for (const [file, content] of Object.entries(release.files))
    writeFileSync(path.join(root, file), content);
  for (const { file } of pending) unlinkSync(path.join(root, file));
  console.log(release.version);
}

if (import.meta.main) {
  try {
    const { values, positionals } = parseOptions(
      {
        allowPositionals: true,
        options: {
          base: { type: "string" },
          prepare: { type: "boolean" },
          add: { type: "boolean" },
        },
      },
      usage,
    );
    const root = repositoryRoot();
    const read = worktreeReader(root);
    if (values.add === true && values.base === undefined && values.prepare !== true)
      add(root, positionals);
    else if (positionals.length > 0 || values.add === true)
      throw new Error(`Choose exactly one mode. Usage: ${usage}`);
    else if (values.prepare === true && values.base === undefined) prepare(root, read);
    else if (values.prepare !== true && values.base !== undefined && values.base !== "")
      check(root, values.base, read);
    else throw new Error(`Choose exactly one mode. Usage: ${usage}`);
  } catch (error) {
    reportCliError("release-fragments", error);
  }
}
