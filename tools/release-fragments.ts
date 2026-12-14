import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { parseOptions, reportCliError } from "./diagnostic.ts";
import { gitFiles, repositoryRoot, runCommand } from "./git.ts";

const directory = "changes/";
const fragmentPath = /^changes\/[a-z0-9]+(?:-[a-z0-9]+)*\.md$/u;
const packageDir = "packages/swarmready/";
const manifest = `${packageDir}package.json`;
const changelog = "CHANGELOG.md";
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
  body: string;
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
  if (bump === "skip" && (body.match(/[\p{L}\p{N}]+/gu)?.length ?? 0) < 3)
    throw new Error(`${file}: explain the skip in at least three words. ${fragmentHelp}`);
  return { file, level: levels.indexOf(bump), section, body };
}

function fragments(files: string[], read: Read): Fragment[] {
  return files.sort().map((file) => parseFragment(file, read(file)));
}

function add(root: string, [bump, section, summary, ...extra]: string[]) {
  if (bump === undefined || section === undefined || summary === undefined || extra.length > 0)
    throw new Error(fragmentHelp);
  const branch = git(root, ["branch", "--show-current"]).trim().toLowerCase();
  const slug = branch.replaceAll(/[^a-z0-9]+/gu, "-").replaceAll(/^-|-$/gu, "");
  const file = `${directory}${slug === "" ? "change" : slug}-${randomUUID()}.md`;
  const content = `---\nbump: ${bump}\nsection: ${section}\n---\n\n${summary.trim()}\n`;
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
      .map(({ body }) => `- ${body.replaceAll("\n", "\n  ")}`);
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

function checkRelease(root: string, base: string, changed: string[], read: Read) {
  const edited = changed.includes(changelog) ? changelog : manifest;
  const baseRead = (file: string) => git(root, ["show", `${base}:${file}`]);
  const pending = fragments(
    paths(git(root, ["ls-tree", "-rz", "--name-only", base, "--", directory])),
    baseRead,
  );
  const manualEdit = `${edited}: edited outside a generated release. Restore the edited files and run ${addCommand}, or regenerate a release with node tools/release-fragments.ts --prepare.`;
  if (!pending.some(({ level }) => level >= 0)) throw new Error(manualEdit);
  const release = releaseFiles(pending, baseRead);
  const expected = [...Object.keys(release.files), ...pending.map(({ file }) => file)].sort();
  const tracked = new Set(gitFiles(root, ["--", directory]));
  if (
    changed.join("\0") !== expected.join("\0") ||
    Object.entries(release.files).some(([file, content]) => read(file) !== content) ||
    pending.some(({ file }) => tracked.has(file))
  )
    throw new Error(manualEdit);
}

function check(root: string, ref: string, read: Read) {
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
    if (base !== tip)
      throw new Error(
        "The base advanced. Regenerate the release from current main with node tools/release-fragments.ts --prepare.",
      );
    checkRelease(root, base, changed, read);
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
  if (added.size > 0) return;
  const unstagedFiles = untracked();
  if (![...changed, ...unstagedFiles].some((file) => file.startsWith(packageDir))) return;
  const unstaged = unstagedFiles.find((file) => fragmentPath.test(file));
  if (unstaged !== undefined)
    throw new Error(`${unstaged}: unstaged change fragment. Stage it with git add -- ${unstaged}.`);
  throw new Error(`${packageDir}: missing change fragment. ${fragmentHelp}`);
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
