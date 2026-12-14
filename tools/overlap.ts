import { printReport } from "./diagnostic.ts";
import { gitFiles, runCommand, runCommandAsync } from "./git.ts";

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
  const branch = git(["rev-parse", "--abbrev-ref", "HEAD"], root).trim();
  const head = git(["rev-parse", "HEAD"], root).trim();
  const diffArgs = ["diff", "--name-only", "--no-renames", "-z"];
  const committed = git([...diffArgs, mergeBase, "HEAD", "--"], root);
  const staged = git([...diffArgs, "--cached", "HEAD", "--"], root);
  const unstaged = git([...diffArgs, "--"], root);
  const paths = new Set([
    ...(committed + staged + unstaged).split("\0").filter(Boolean),
    ...gitFiles(root, ["--others", "--exclude-standard"]),
  ]);
  return { root, branch, head, paths };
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

function reportOverlaps(
  local: ReturnType<typeof localChanges>,
  remote: Awaited<ReturnType<typeof openPulls>>,
): void {
  const overlaps: { number: number; files: string[] }[] = [];
  let incomplete = remote.incomplete;
  for (const pull of remote.pulls) {
    if (
      pull?.headRefName === local.branch &&
      (pull.headRepository?.nameWithOwner === remote.repository || pull.headRefOid === local.head)
    )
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
    if (shared.length > 0) overlaps.push({ number: pull.number, files: shared });
  }
  overlaps.sort((a, b) => b.files.length - a.files.length || a.number - b.number);
  for (const { number, files } of overlaps) {
    console.log(
      `swarmready-check(overlap): PR #${number} shares ${files.map((file) => JSON.stringify(file)).join(", ")}. Review with gh pr diff ${number} before opening or updating your PR.`,
    );
  }
  if (incomplete)
    advise(
      "GitHub results incomplete. Use gh pr list --state open and gh pr diff <number> to inspect additional changes.",
    );
}

async function checkOverlap(): Promise<void> {
  let local: ReturnType<typeof localChanges>;
  try {
    local = localChanges(process.argv[2] ?? "origin/HEAD");
  } catch {
    advise(
      "local changes unreadable. Fetch the target branch and run node tools/overlap.ts <base-ref> from the checkout.",
    );
    return;
  }
  if (local.paths.size === 0) return;

  reportOverlaps(local, await openPulls(local.root));
}

if (import.meta.main) {
  await checkOverlap().catch(() => {
    advise("GitHub results unreadable. Check gh auth status and rerun node tools/overlap.ts.");
  });
}
