import { lstatSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { parseOptions, reportCliError } from "./diagnostic.ts";
import { gitFiles, repositoryRoot, runCommand } from "./git.ts";

const directory = ".changes/";
const packageDir = "packages/swarmready/";
const manifest = `${packageDir}package.json`;
const changelog = "CHANGELOG.md";
const levels = ["patch", "minor", "major"];
const usage = "node tools/release-fragments.ts [--base <commit> | --prepare]";
const fragmentHelp =
  "Add .changes/<unique-slug>.md with bump: patch, minor, major, or skip in the frontmatter and a summary or skip reason below it. See RELEASING.md.";

type Read = (file: string) => string;

interface Fragment {
  file: string;
  level: number;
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
    if (!lstatSync(location).isFile()) throw new Error(`${file}: use a regular file.`);
    return readFileSync(location, "utf8");
  };
}

function fragments(files: string[], read: Read): Fragment[] {
  return files.sort().map((file) => {
    const content = read(file).replaceAll("\r\n", "\n");
    const match = /^---\nbump: (patch|minor|major|skip)\n---\n([\s\S]*)$/u.exec(content);
    const body = match?.[2]?.trim();
    if (
      !/^\.changes\/[a-z0-9]+(?:-[a-z0-9]+)*\.md$/u.test(file) ||
      body === undefined ||
      body === ""
    )
      throw new Error(`${file}: invalid change fragment. ${fragmentHelp}`);
    return { file, level: levels.indexOf(match?.[1] ?? ""), body };
  });
}

function bumpedVersion(version: string, level: number): string {
  const index = 2 - level;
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
  const entries = pending
    .filter((fragment) => fragment.level >= 0)
    .map(({ body }) => `- ${body.replaceAll("\n", "\n  ")}`);
  pkg.version = version;
  return {
    version,
    files: {
      [manifest]: `${JSON.stringify(pkg, null, 2)}\n`,
      [changelog]: `${title}\n## ${version}\n\n${entries.join("\n").replaceAll(/ +$/gmu, "")}\n${previous.slice(title.length)}`,
    },
  };
}

function checkRelease(root: string, base: string, changed: string[], read: Read) {
  const baseRead = (file: string) => git(root, ["show", `${base}:${file}`]);
  const pending = fragments(
    paths(git(root, ["ls-tree", "-rz", "--name-only", base, "--", directory])),
    baseRead,
  );
  const release = releaseFiles(pending, baseRead);
  const expected = [...Object.keys(release.files), ...pending.map(({ file }) => file)].sort();
  const tracked = new Set(gitFiles(root, ["--", directory]));
  if (
    changed.join("\0") !== expected.join("\0") ||
    Object.entries(release.files).some(([file, content]) => read(file) !== content) ||
    pending.some(({ file }) => tracked.has(file))
  )
    throw new Error(
      `${changelog}: commit only generated release files and fragment deletions. Regenerate from the PR base with node tools/release-fragments.ts --prepare.`,
    );
}

function check(root: string, ref: string, read: Read) {
  const base = git(root, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]).trim();
  const diff = ["diff", "--no-renames", "--name-only", "-z"];
  const changed = paths(git(root, [...diff, base, "--"]));
  const version = (content: string) => (JSON.parse(content) as { version: string }).version;
  if (
    changed.includes(changelog) ||
    (changed.includes(manifest) &&
      version(read(manifest)) !== version(git(root, ["show", `${base}:${manifest}`])))
  ) {
    checkRelease(root, base, changed, read);
    return;
  }
  const removed = paths(git(root, [...diff, "--diff-filter=D", base, "--", directory]));
  if (removed.length > 0)
    throw new Error(
      `${removed[0]}: restore pending fragments. Consume them with node tools/release-fragments.ts --prepare in a release PR.`,
    );
  fragments(
    changed.filter((file) => file.startsWith(directory)),
    read,
  );
  if (!changed.some((file) => file.startsWith(packageDir))) return;
  const added = git(root, [...diff, "--diff-filter=A", base, "--", directory]);
  if (added === "") throw new Error(`${packageDir}: missing change fragment. ${fragmentHelp}`);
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
    const { values } = parseOptions(
      { options: { base: { type: "string" }, prepare: { type: "boolean" } } },
      usage,
    );
    const root = repositoryRoot();
    const read = worktreeReader(root);
    if (values.prepare === true && values.base === undefined) prepare(root, read);
    else if (values.prepare !== true && values.base !== undefined && values.base !== "")
      check(root, values.base, read);
    else throw new Error(`Choose exactly one mode. Usage: ${usage}`);
  } catch (error) {
    reportCliError("release-fragments", error);
  }
}
