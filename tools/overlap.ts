import { printReport } from "./diagnostic.ts";
import { gitFiles, runCommand, runCommandAsync } from "./git.ts";

const maxReportedPulls = 8;
const maxReportedFiles = 5;

const query = `
query OverlappingPulls($owner: String!, $repo: String!) {
  rateLimit { cost }
  repository(owner: $owner, name: $repo) {
    nameWithOwner
    pullRequests(first: 100, states: OPEN, orderBy: {field: UPDATED_AT, direction: DESC}) {
      pageInfo { hasNextPage }
      nodes {
        number
        headRefName
        baseRefName
        headRefOid
        headRepository { nameWithOwner }
        files(first: 100) {
          pageInfo { hasNextPage }
          nodes { path }
        }
      }
    }
  }
}`;

interface Page<T> {
  nodes: (T | null)[] | null;
  pageInfo: { hasNextPage: boolean };
}

interface Pull {
  number: number;
  headRefName: string;
  baseRefName: string;
  headRefOid: string;
  headRepository: { nameWithOwner: string } | null;
  files: Page<{ path: string }> | null;
}

interface QueryResult {
  errors?: unknown[];
  data?: {
    repository: { nameWithOwner: string; pullRequests: Page<Pull> } | null;
  };
}

function advise(problem: string): void {
  printReport({ check: "overlap", severity: "skipped", problem }, false);
}

function git(args: string[], cwd: string): string {
  const result = runCommand("git", args, cwd);
  if (result.status !== 0) throw new Error("Git command failed");
  return result.stdout;
}

function localChanges(base: string) {
  const root = git(["rev-parse", "--show-toplevel"], process.cwd()).trimEnd();
  const mergeBase = git(["merge-base", "--", base, "HEAD"], root).trim();
  const baseCommit = git(
    ["rev-parse", "--verify", "--end-of-options", `${base}^{commit}`],
    root,
  ).trim();
  const branch = git(["branch", "--show-current"], root).trimEnd();
  const head = git(["rev-parse", "HEAD"], root).trim();
  const diffArgs = ["diff", "--name-only", "--no-renames", "-z"];
  const committed = git([...diffArgs, mergeBase, "HEAD", "--"], root);
  const staged = git([...diffArgs, "--cached", "HEAD", "--"], root);
  const unstaged = git([...diffArgs, "--"], root);
  const paths = new Set([
    ...(committed + staged + unstaged).split("\0").filter(Boolean),
    ...gitFiles(root, ["--others", "--exclude-standard"]),
  ]);
  return { root, branch, head, baseCommit, paths };
}

function isOwnAncestor(
  pull: Pull,
  local: ReturnType<typeof localChanges>,
  repository: string,
): boolean {
  if (
    pull.headRepository?.nameWithOwner !== repository ||
    !/^(?:[a-f\d]{40}|[a-f\d]{64})$/u.test(pull.headRefOid)
  )
    return false;
  const ancestor = (target: string) =>
    runCommand("git", ["merge-base", "--is-ancestor", pull.headRefOid, target], local.root).status;
  return ancestor(local.baseCommit) === 1 && ancestor(local.head) === 0;
}

async function openPulls(root: string) {
  const { status, stdout } = await runCommandAsync(
    "gh",
    ["api", "graphql", "-F", "owner={owner}", "-F", "repo={repo}", "-f", `query=${query}`],
    root,
    10_000,
  );
  if (status !== 0) throw new Error("GraphQL request failed");

  const result = JSON.parse(stdout) as QueryResult;
  const repository = result.data?.repository;
  const pulls = repository?.pullRequests.nodes;
  if (
    (result.errors?.length ?? 0) > 0 ||
    repository === undefined ||
    repository === null ||
    pulls === undefined ||
    pulls === null
  )
    throw new Error("GraphQL response unreadable");

  return {
    repository: repository.nameWithOwner,
    pulls,
    incomplete: repository.pullRequests.pageInfo.hasNextPage,
  };
}

interface Overlap {
  number: number;
  files: string[];
}

function isOwnPull(pull: Pull | null, local: ReturnType<typeof localChanges>, repository: string) {
  return (
    pull?.headRepository?.nameWithOwner === repository &&
    (pull.headRefOid === local.head || (local.branch !== "" && pull.headRefName === local.branch))
  );
}

function stackParents(
  local: ReturnType<typeof localChanges>,
  remote: Awaited<ReturnType<typeof openPulls>>,
): Set<number> {
  const ownPulls = remote.pulls.filter((pull) => isOwnPull(pull, local, remote.repository));
  const parents = new Set<number>();
  const visited = new Set<string>();
  let branch = ownPulls.length === 1 ? ownPulls[0]?.baseRefName : undefined;
  while (branch !== undefined && branch !== "" && !visited.has(branch)) {
    visited.add(branch);
    const matches = remote.pulls.filter(
      (pull) =>
        pull?.headRepository?.nameWithOwner === remote.repository && pull.headRefName === branch,
    );
    if (matches.length !== 1) break;
    const parent = matches[0];
    if (!parent || isOwnPull(parent, local, remote.repository)) break;
    parents.add(parent.number);
    branch = parent.baseRefName;
  }
  return parents;
}

function reportOverlaps(
  local: ReturnType<typeof localChanges>,
  remote: Awaited<ReturnType<typeof openPulls>>,
): void {
  const overlaps: Overlap[] = [];
  const parents = stackParents(local, remote);
  let incomplete = remote.incomplete;
  for (const pull of remote.pulls) {
    if (isOwnPull(pull, local, remote.repository) || (pull !== null && parents.has(pull.number)))
      continue;
    const files = pull?.files;
    const nodes = files?.nodes;
    if (
      pull === null ||
      files === undefined ||
      files === null ||
      nodes === undefined ||
      nodes === null
    ) {
      incomplete = true;
      continue;
    }
    incomplete ||= files.pageInfo.hasNextPage || nodes.includes(null);
    const shared = nodes
      .flatMap((file) => (file !== null && local.paths.has(file.path) ? [file.path] : []))
      .sort();
    if (shared.length > 0 && !isOwnAncestor(pull, local, remote.repository))
      overlaps.push({ number: pull.number, files: shared });
  }
  printOverlaps(overlaps, incomplete);
}

function printOverlaps(overlaps: Overlap[], incomplete: boolean): void {
  overlaps.sort((a, b) => b.files.length - a.files.length || a.number - b.number);
  for (const { number, files } of overlaps.slice(0, maxReportedPulls)) {
    const shown = files.slice(0, maxReportedFiles).map((file) => JSON.stringify(file));
    const hidden = files.length - shown.length;
    console.log(
      `swarmready-check(overlap): PR #${number} shares ${shown.join(", ")}${hidden > 0 ? ` +${hidden} more` : ""}. Inspect with gh pr diff ${number}, then rebase onto its changes after it lands or coordinate by commenting on it.`,
    );
  }
  if (incomplete)
    advise(
      "GitHub results incomplete. Use gh pr list --state open and gh pr diff <number> to inspect additional changes.",
    );
  const hidden = overlaps.length - maxReportedPulls;
  if (hidden > 0) console.log(`swarmready-check(overlap): +${hidden} more PRs`);
}

async function checkOverlap(): Promise<void> {
  let local: ReturnType<typeof localChanges>;
  try {
    local = localChanges(process.argv[2] ?? "origin/HEAD");
  } catch {
    advise(
      "local changes unreadable. Fetch the target branch and run pnpm overlap <base-ref> from the checkout.",
    );
    return;
  }
  if (local.paths.size === 0) return;

  reportOverlaps(local, await openPulls(local.root));
}

if (import.meta.main) {
  await checkOverlap().catch(() => {
    advise("GitHub results unreadable. Check gh auth status and rerun pnpm overlap.");
  });
}
