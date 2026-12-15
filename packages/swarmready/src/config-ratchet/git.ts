import { spawnSync } from "node:child_process";

function git(args: string[], fix: string, allowMissing = false): string {
  const result = spawnSync("git", args, {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_NO_LAZY_FETCH: "1",
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_LITERAL_PATHSPECS: "0",
      GIT_GLOB_PATHSPECS: "0",
      GIT_NOGLOB_PATHSPECS: "0",
      GIT_ICASE_PATHSPECS: "0",
    },
    maxBuffer: 128 * 1024 * 1024,
    timeout: 10_000,
  });
  if (allowMissing && result.status === 1) return "";
  if (result.status !== 0) throw new Error(fix);
  return result.stdout;
}

export function repositoryRoot(): string {
  return git(
    ["rev-parse", "--show-toplevel"],
    "Run swarmready-config-ratchet from a Git checkout.",
  ).replace(/\r?\n$/u, "");
}

export function revisions(ref: string): { base: string; head: string } {
  const checkout = "Run swarmready-config-ratchet from a Git checkout with a committed HEAD.";
  const resolve = (name: string) =>
    git(
      ["rev-parse", "--verify", "--quiet", "--end-of-options", `${name}^{commit}`],
      checkout,
      true,
    ).trim();
  const head = resolve("HEAD");
  if (head === "") throw new Error(checkout);
  const target = resolve(ref);
  const base = target === "" ? "" : git(["merge-base", target, head], checkout, true).trim();
  if (base !== "") return { base, head };
  const shallow = git(["rev-parse", "--is-shallow-repository"], checkout).trim() === "true";
  const fetch = shallow ? "git fetch --unshallow origin" : "git fetch origin";
  throw new Error(
    `Cannot find the merge base for --base ${JSON.stringify(ref)}. Run ${fetch} '+refs/heads/*:refs/remotes/origin/*', then pass the fetched target ref or commit to --base.`,
  );
}

export function readBlob(commit: string, file: string): string | undefined {
  const location = `${commit}:${file}`;
  const fix = `Cannot read ${JSON.stringify(location)}. Restore the Git object or fetch the target history, then rerun.`;
  const entry = git(
    ["--literal-pathspecs", "ls-tree", "--full-tree", "-z", commit, "--", file],
    fix,
  );
  if (entry === "") return;
  if (!/^100(?:644|755) blob /u.test(entry)) {
    throw new Error(
      `${JSON.stringify(location)} must be a regular file. Commit the JSON contents at this path.`,
    );
  }
  return git(["cat-file", "blob", location], fix);
}

function treePaths(base: string, head: string, patterns: string[]): string[] {
  return git(
    [
      "diff-tree",
      "-r",
      "--no-commit-id",
      "--no-renames",
      "--no-relative",
      "--ignore-submodules=none",
      "--name-only",
      "-z",
      base,
      head,
      "--",
      ...patterns,
    ],
    "Cannot list nested Oxlint configs. Restore the Git tree or fetch the target history, then rerun.",
  )
    .split("\0")
    .filter(Boolean);
}

export function emptyTree(): string {
  return git(
    ["hash-object", "-t", "tree", "--stdin"],
    "Cannot determine the empty Git tree. Run swarmready-config-ratchet from a Git checkout.",
  ).trim();
}

export function nestedConfigs(empty: string, commit: string): string[] {
  return treePaths(empty, commit, [":(glob)**/.oxlintrc.json", ":(glob)**/.oxlintrc.jsonc"]).filter(
    (file) => file.includes("/"),
  );
}

export function configPathsChanged(base: string, head: string): boolean {
  return (
    base !== head && treePaths(base, head, [":(glob)**/*.json", ":(glob)**/*.jsonc"]).length > 0
  );
}

export function addedFragments(base: string, head: string, directory: string): string[] {
  return git(
    [
      "--literal-pathspecs",
      "diff",
      "--no-renames",
      "--diff-filter=A",
      "--no-relative",
      "--name-only",
      "-z",
      base,
      head,
      "--",
      directory,
    ],
    `Cannot list exception fragments in ${JSON.stringify(directory)}. Fetch the target history, then rerun.`,
  )
    .split("\0")
    .filter((file) => file.endsWith(".json"))
    .sort();
}
