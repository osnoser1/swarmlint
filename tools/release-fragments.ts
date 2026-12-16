import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { parseOptions, reportCliError } from "./diagnostic.ts";
import { gitFiles, repositoryRoot, runCommand } from "./git.ts";
import {
  effectiveFragments,
  fragments,
  isPackageName,
  packageNames,
  parseFragment,
  type Fragment,
  type PackageName,
} from "./release-fragment-parser.ts";
import { buildInputChecker } from "./release-inputs.ts";

const directory = "changes/";
const fragmentPath = /^changes\/[a-z0-9]+(?:-[a-z0-9]+)*\.md$/u;
const configFile = "release-fragments.json";
const sharedGuardedPaths = [
  "LICENSE",
  "tsconfig.json",
  "pnpm-workspace.yaml",
  ".nvmrc",
  ".npmrc",
  ".pnpmfile.cjs",
  ".pnpmfile.mjs",
  ".gitattributes",
  "tools/package-assets.ts",
];
const swarmreadyGuardedPaths = [configFile, ".github/workflows/release.yml"];
const packageDir = (name: PackageName) => `packages/${name}/`;
const manifestPath = (name: PackageName) => `${packageDir(name)}package.json`;
const changelogPath = (name: PackageName) =>
  name === "swarmready" ? "CHANGELOG.md" : `${packageDir(name)}CHANGELOG.md`;
const sections = ["Added", "Changed", "Deprecated", "Removed", "Fixed", "Security"];
const packageChoice = "<swarmready|swarmready-tools>";
const addCommand = (name?: PackageName, supersedes?: string) => {
  const pkg =
    name === undefined && supersedes !== undefined ? "" : ` --package ${name ?? packageChoice}`;
  const amend = supersedes === undefined ? "" : ` --supersedes ${supersedes}`;
  return `pnpm changes:add${pkg}${amend} <bump> <section> <summary>`;
};
const prepareCommand = (name: PackageName) =>
  `node tools/release-fragments.ts --prepare --package ${name}`;
const consumeSkipsCommand = (name: string) =>
  `node tools/release-fragments.ts --consume-skips --package ${name}`;
const usage = `node tools/release-fragments.ts [--base <commit> | --prepare [--package ${packageChoice}] | --consume-skips [--package ${packageChoice}] | --add [--package ${packageChoice}] [--supersedes <fragment>] <bump> <section> <summary>]`;
const fragmentHelp = (name?: PackageName, supersedes?: string) =>
  `Run ${addCommand(name, supersedes)}. See RELEASING.md.`;

type Read = (file: string) => string;

function git(root: string, args: string[], recovery = usage): string {
  const result = runCommand("git", args, root);
  if (result.status !== 0 && (args[0] === "rm" || args[0] === "add")) {
    const detail = result.stderr.trim().split("\n")[0] ?? "";
    throw new Error(
      `git ${args[0]} failed${detail === "" ? "" : ` (${detail})`}. Fix the cause, then ${recovery}.`,
    );
  }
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

const diff = ["diff", "--no-renames", "--name-only", "-z"];

function untracked(root: string): string[] {
  return paths(git(root, ["ls-files", "-z", "--others", "--exclude-standard"]));
}

function inferPackage(root: string): PackageName {
  const ref = ["origin/main", "main"].find(
    (candidate) => runCommand("git", ["rev-parse", "--verify", candidate], root).status === 0,
  );
  if (ref === undefined) throw new Error(`Fetch origin/main or run ${addCommand()}.`);
  const base = git(root, ["merge-base", ref, "HEAD"]).trim();
  const changed = [...paths(git(root, [...diff, base, "--"])), ...untracked(root)];
  const names = packageNames.filter((name) =>
    changed.some((file) => file.startsWith(packageDir(name))),
  );
  const [name] = names;
  if (name === undefined || names.length > 1) {
    const touched =
      name === undefined
        ? [...new Set(changed.map((file) => `${path.posix.dirname(file)}/`))].sort()
        : names.map(packageDir);
    throw new Error(
      `Expected changes under exactly one package directory. Touched directories: ${touched.join(", ") || "none"}. ${fragmentHelp()}`,
    );
  }
  return name;
}

function add(
  root: string,
  [bump, section, summary, ...extra]: string[],
  supersedes: string | undefined,
  name: PackageName | undefined,
  read: Read,
) {
  if (bump === undefined || section === undefined || summary === undefined || extra.length > 0)
    throw new Error(fragmentHelp(name, supersedes));
  let originalPackage: PackageName | undefined;
  if (supersedes !== undefined) {
    if (!fragmentPath.test(supersedes) || !gitFiles(root, ["--", supersedes]).includes(supersedes))
      throw new Error(
        `${supersedes}: not a pending fragment. Pass a tracked path under ${directory} to --supersedes.`,
      );
    originalPackage = parseFragment(supersedes, read(supersedes)).packageName;
    if (name !== undefined && name !== originalPackage)
      throw new Error(
        `${supersedes}: cannot supersede a fragment from another package. ${fragmentHelp(originalPackage, supersedes)}`,
      );
  }
  const packageName = name ?? originalPackage ?? inferPackage(root);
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
  const header = supersedes === undefined ? "" : `supersedes: ${supersedes}\n`;
  const content = `---\npackage: ${packageName}\nbump: ${bump}\nsection: ${section}\n${header}---\n\n${body}\n`;
  parseFragment(file, content, fragmentHelp(name, supersedes));
  mkdirSync(path.join(root, directory), { recursive: true });
  writeFileSync(path.join(root, file), content, { flag: "wx" });
  console.log(file);
}

function bumpedVersion(manifest: string, version: unknown, level: number): string {
  if (typeof version !== "string")
    throw new Error(`${manifest}: use a stable X.Y.Z version before preparing a release.`);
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

function releaseFiles(name: PackageName, all: Fragment[], read: Read, hasChangelog: boolean) {
  const pending = effectiveFragments(all);
  const level = Math.max(-1, ...pending.map((fragment) => fragment.level));
  if (level < 0) throw new Error(`No releasable fragments for ${name}. ${fragmentHelp(name)}`);
  const changelog = changelogPath(name);
  const manifest = manifestPath(name);
  const title = "# Changelog\n";
  const previous = hasChangelog || name === "swarmready" ? read(changelog) : title;
  if (!previous.startsWith(title))
    throw new Error(`${changelog}: restore the '# Changelog' heading before preparing a release.`);
  const pkg = JSON.parse(read(manifest)) as { version: string };
  const version = bumpedVersion(manifest, pkg.version, level);
  const entries = sections.flatMap((section) => {
    const bullets = pending
      .filter((fragment) => fragment.level >= 0 && fragment.section === section)
      .sort(
        (a, b) =>
          Number(b.level === 2) - Number(a.level === 2) ||
          (a.file < b.file ? -1 : a.file > b.file ? 1 : 0),
      )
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

function treeHas(root: string, ref: string, file: string): boolean {
  return git(root, ["ls-tree", ref, "--", file]).trim() !== "";
}

function treeFragments(root: string, ref: string): string[] {
  return paths(git(root, ["ls-tree", "-rz", "--name-only", ref, "--", directory]));
}

function checkRelease(
  root: string,
  name: PackageName,
  refs: { base: string; tip: string },
  changed: string[],
  unstaged: string[],
  read: Read,
) {
  const baseRead = (file: string) => git(root, ["show", `${refs.base}:${file}`]);
  const pending = fragments(treeFragments(root, refs.base), baseRead).filter(
    ({ packageName }) => packageName === name,
  );
  const tracked = new Set(gitFiles(root, ["--", directory]));
  const consumed = pending.filter(({ file }) => !tracked.has(file));
  const manifest = manifestPath(name);
  const changelog = changelogPath(name);
  const expected = [manifest, changelog, ...consumed.map(({ file }) => file)].sort();
  const command = prepareCommand(name);
  const extra = [...changed.filter((file) => !expected.includes(file)), ...unstaged].sort();
  if (extra.length > 0)
    throw new Error(
      `${extra.join(", ")}: unexpected file(s) in release PR. Release PRs may contain only generated release files. Run ${command}.`,
    );
  const missingGenerated = [manifest, changelog].find((file) => !changed.includes(file));
  if (missingGenerated !== undefined)
    throw new Error(`${missingGenerated}: does not match the generated release. Run ${command}.`);
  if (!effectiveFragments(consumed).some(({ level }) => level >= 0))
    throw new Error(`Release PR does not match the generated release. Run ${command}.`);
  const release = releaseFiles(name, consumed, baseRead, treeHas(root, refs.base, changelog));
  const mismatch = Object.entries(release.files).find(([file, content]) => read(file) !== content);
  if (mismatch !== undefined)
    throw new Error(`${mismatch[0]}: does not match the generated release. Run ${command}.`);
  const left = pending.find(({ file }) => tracked.has(file));
  if (refs.base !== refs.tip || left !== undefined)
    throw new Error(
      `${left === undefined ? "The base advanced" : `${left.file}: not consumed; the base advanced or the release was edited`}. Regenerate the release from a clean checkout of current main with ${command}.`,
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

function guardedPath(
  name: PackageName,
  changed: string[],
  extra: string[],
  inputChanged: ReturnType<typeof buildInputChecker>,
): string | undefined {
  const guarded = [
    packageDir(name),
    ...sharedGuardedPaths,
    ...(name === "swarmready" ? swarmreadyGuardedPaths : []),
  ];
  const matches = (file: string, entries: string[]) =>
    entries.some((entry) => (entry.endsWith("/") ? file.startsWith(entry) : file === entry));
  return changed.find((file) => {
    if (name === "swarmready" && matches(file, extra)) return true;
    if (
      file === "package.json" ||
      file === "pnpm-lock.yaml" ||
      (name === "swarmready" && file === manifestPath(name))
    )
      return inputChanged(name, file);
    return matches(file, guarded);
  });
}

function releaseEdited(
  root: string,
  base: string,
  name: PackageName,
  changed: string[],
  read: Read,
) {
  const manifest = manifestPath(name);
  const changelog = changelogPath(name);
  const baseRead = (file: string) => git(root, ["show", `${base}:${file}`]);
  const version = (content: string) => (JSON.parse(content) as { version: string }).version;
  const versionEdited =
    changed.includes(manifest) &&
    treeHas(root, base, manifest) &&
    version(read(manifest)) !== version(baseRead(manifest));
  if (versionEdited) return true;
  if (!changed.includes(changelog)) return false;
  // Permit only the published 0.5.0 references corrected in issue #268.
  return (
    name !== "swarmready" ||
    read(changelog) !==
      baseRead(changelog)
        .replace("`rules/<rule-id>.md`", "`catalog.md`")
        .replace("`rules/swarmready/no-internal-barrels.md`", "`catalog.md`")
  );
}

function checkRemoved(
  root: string,
  refs: { base: string; tip: string },
  removed: string[],
  changed: string[],
  unstaged: string[],
) {
  const pending = fragments(treeFragments(root, refs.base), (file) =>
    git(root, ["show", `${refs.base}:${file}`]),
  );
  const first = removed[0];
  const removedPaths = new Set(removed);
  const deleted = pending.filter(({ file }) => removedPaths.has(file));
  const name = deleted[0]?.packageName;
  const mixedSkips =
    deleted.every(({ level }) => level < 0) &&
    deleted.some(({ packageName }) => packageName !== name);
  const selected = pending.filter(({ packageName }) => packageName === name);
  if (
    refs.base === refs.tip &&
    unstaged.length === 0 &&
    changed.join("\0") === removed.join("\0") &&
    removed.join("\0") === selected.map(({ file }) => file).join("\0") &&
    selected.every(({ level }) => level < 0)
  )
    return;
  if (mixedSkips)
    throw new Error(
      `${first}: skip cleanup spans both packages. Restore the deletions and run ${consumeSkipsCommand("<name>")} in a separate PR per package.`,
    );
  throw new Error(
    `${first}: restore pending fragments with git restore --source=${refs.base} --staged --worktree -- ${first}.`,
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
  const changed = paths(git(root, [...diff, base, "--"]));
  const unstagedFiles = untracked(root);
  const allChanged = [...new Set([...changed, ...unstagedFiles])].sort();
  const release = packageNames.find((name) => releaseEdited(root, base, name, changed, read));
  if (release !== undefined) {
    checkRelease(root, release, { base, tip }, changed, unstagedFiles, read);
    return;
  }
  const removed = paths(git(root, [...diff, "--diff-filter=D", base, "--", directory]));
  if (removed.length > 0) {
    checkRemoved(root, { base, tip }, removed, changed, unstagedFiles);
    return;
  }
  const updated = changed.filter((file) => file.startsWith(directory));
  const added = new Set(paths(git(root, [...diff, "--diff-filter=A", base, "--", directory])));
  const basePending = new Set(updated.length === 0 ? [] : treeFragments(root, base));
  const notes: Fragment[] = [];
  for (const file of updated) {
    if (added.has(file)) {
      const released = git(root, [
        "log",
        "--diff-filter=D",
        "--format=%h",
        "-n",
        "1",
        base,
        "--",
        file,
      ]).trim();
      if (released !== "")
        throw new Error(
          `${file}: already deleted by commit ${released}, so its note was released or cleaned up. Drop it: rebase a stale branch onto current main, or for a re-applied change run ${addCommand()} to record a new note.`,
        );
      const note = parseFragment(file, read(file));
      const { supersedes } = note;
      if (supersedes !== undefined && !basePending.has(supersedes) && !added.has(supersedes))
        throw new Error(
          `${file}: supersedes ${supersedes}, which is not pending on ${base}. Point supersedes at a pending fragment.`,
        );
      notes.push(note);
      continue;
    }
    throw new Error(
      `${file}: pending fragment edited. Restore it with git restore --source=${base} --staged --worktree -- ${file}; to correct its wording, run ${addCommand(undefined, file)} for this PR.`,
    );
  }
  if (notes.length > 0)
    effectiveFragments([
      ...fragments([...basePending], (file) => git(root, ["show", `${base}:${file}`])),
      ...notes,
    ]);
  if (changed.includes(configFile) && gitFiles(root, ["--", configFile]).includes(configFile))
    parseGuardedPaths(read(configFile));
  const config = runCommand("git", ["show", `${base}:${configFile}`], root);
  const extra = config.status === 0 ? parseGuardedPaths(config.stdout) : [];
  const inputChanged = buildInputChecker((file) => {
    const entry = git(root, ["ls-tree", base, "--", file]);
    if (!entry.startsWith("100644 ")) return undefined;
    return [git(root, ["show", `${base}:${file}`]), read(file)];
  });
  for (const name of packageNames) {
    if (notes.some(({ packageName }) => packageName === name)) continue;
    // The tools package may not be in the workspace yet. Its own first inputs are still guarded.
    if (
      name === "swarmready-tools" &&
      !allChanged.some((file) => file.startsWith(packageDir(name))) &&
      !treeHas(root, base, manifestPath(name))
    )
      continue;
    const guarded = guardedPath(name, allChanged, extra, inputChanged);
    if (guarded === undefined) continue;
    const unstaged = unstagedFiles.find(
      (file) => fragmentPath.test(file) && parseFragment(file, read(file)).packageName === name,
    );
    if (unstaged !== undefined)
      throw new Error(
        `${unstaged}: unstaged change fragment. Stage it with git add -- ${unstaged}.`,
      );
    throw new Error(`${guarded}: missing change fragment. ${fragmentHelp(name)}`);
  }
}

function prepare(root: string, name: PackageName, read: Read) {
  if (git(root, ["status", "--porcelain"]) !== "")
    throw new Error("Use a clean checkout of the release base before running --prepare.");
  const manifest = manifestPath(name);
  const changelog = changelogPath(name);
  if (!treeHas(root, "HEAD", manifest))
    throw new Error(`${manifest}: add the package before running ${prepareCommand(name)}.`);
  const all = fragments(gitFiles(root, ["--", directory]), read);
  effectiveFragments(all);
  const pending = all.filter(({ packageName }) => packageName === name);
  const hasChangelog = treeHas(root, "HEAD", changelog);
  const release = releaseFiles(name, pending, read, hasChangelog);
  const files = pending.map(({ file }) => file);
  const restore = [manifest, ...(hasChangelog ? [changelog] : []), ...files];
  const removeNewChangelog = hasChangelog ? "" : `; remove the generated ${changelog}`;
  const recovery = `run git restore --source=HEAD --staged --worktree -- ${restore.join(" ")}${removeNewChangelog}, then retry ${prepareCommand(name)}`;
  for (const [file, content] of Object.entries(release.files))
    writeFileSync(path.join(root, file), content, {
      flag: file === changelog && !hasChangelog ? "wx" : "w",
    });
  git(root, ["rm", "--quiet", "--", ...files], recovery);
  git(root, ["add", "--", changelog, manifest], recovery);
  console.log(release.version);
}

function consumeSkips(root: string, name: PackageName, read: Read) {
  if (git(root, ["status", "--porcelain"]) !== "")
    throw new Error("Use a clean checkout of the base before running --consume-skips.");
  const pending = fragments(gitFiles(root, ["--", directory]), read).filter(
    ({ packageName }) => packageName === name,
  );
  if (pending.length === 0)
    throw new Error(
      `No pending fragments for ${name}. Run --consume-skips only when skips are pending.`,
    );
  if (pending.some(({ level }) => level >= 0))
    throw new Error(`Releasable fragments are pending for ${name}. Run ${prepareCommand(name)}.`);
  git(root, ["rm", "--quiet", "--", ...pending.map(({ file }) => file)]);
}

if (import.meta.main) {
  try {
    const { values, positionals } = parseOptions(
      {
        allowPositionals: true,
        options: {
          base: { type: "string" },
          package: { type: "string" },
          prepare: { type: "boolean" },
          "consume-skips": { type: "boolean" },
          add: { type: "boolean" },
          supersedes: { type: "string" },
        },
      },
      usage,
    );
    const name = values.package;
    if (name !== undefined && values.base !== undefined)
      throw new Error(
        "--package does not apply to --base. Run node tools/release-fragments.ts --base <commit>.",
      );
    if (name !== undefined && !isPackageName(name))
      throw new Error(`Pass --package swarmready or --package swarmready-tools. Usage: ${usage}`);
    const root = repositoryRoot();
    const read = worktreeReader(root);
    if (
      values.add === true &&
      values.base === undefined &&
      values.prepare !== true &&
      values["consume-skips"] !== true
    )
      add(root, positionals, values.supersedes, name, read);
    else if (positionals.length > 0 || values.add === true || values.supersedes !== undefined)
      throw new Error(`Choose exactly one mode. Usage: ${usage}`);
    else if (
      values.prepare === true &&
      values.base === undefined &&
      values["consume-skips"] !== true
    )
      prepare(root, name ?? "swarmready", read);
    else if (
      values["consume-skips"] === true &&
      values.base === undefined &&
      values.prepare !== true
    )
      consumeSkips(root, name ?? "swarmready", read);
    else if (
      values.prepare !== true &&
      values["consume-skips"] !== true &&
      values.base !== undefined &&
      values.base !== ""
    )
      check(root, values.base, read);
    else throw new Error(`Choose exactly one mode. Usage: ${usage}`);
  } catch (error) {
    reportCliError("release-fragments", error);
  }
}
