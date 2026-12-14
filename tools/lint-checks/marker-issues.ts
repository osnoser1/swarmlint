import { readFileSync } from "node:fs";

import { gitFiles, repositoryRoot, runCommandAsync } from "../git.ts";
import { standaloneLineComments } from "./lib/line-headroom-count.ts";

type Marker = { path: string; line: number; issue: string };
const markerPattern = /^(?:timing-exception: [\w-]+|quarantine:) #([1-9]\d*) \S/u;
const testFile = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;

export function markers(path: string, source: string): Marker[] {
  return standaloneLineComments(source).flatMap(({ line, text }) => {
    const issue = markerPattern.exec(text)?.[1];
    return issue === undefined ? [] : [{ path, line, issue }];
  });
}

export function query(issues: string[]): string {
  return `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${issues.map((number, index) => `i${index}:issue(number:${number}){state}`).join(" ")}}}`;
}

export function failures(found: Marker[], issues: string[], response: unknown): string[] {
  const data = response as {
    data?: { repository?: Record<string, { state?: string } | null> | null };
    errors?: { type?: string; path?: unknown[] }[];
  };
  if (
    (data.errors !== undefined &&
      (!Array.isArray(data.errors) ||
        data.errors.some(
          (error) =>
            error.type !== "NOT_FOUND" ||
            !Array.isArray(error.path) ||
            error.path.length !== 2 ||
            error.path[0] !== "repository" ||
            typeof error.path[1] !== "string" ||
            !/^i\d+$/u.test(error.path[1]) ||
            data.data?.repository?.[error.path[1]] !== null,
        ))) ||
    data.data?.repository === null ||
    data.data?.repository === undefined
  )
    throw new Error("invalid GitHub response");
  const repository = data.data.repository;
  return found.flatMap(({ path, line, issue }) => {
    const result = repository[`i${issues.indexOf(issue)}`];
    if (
      result === undefined ||
      (result !== null && result.state !== "OPEN" && result.state !== "CLOSED")
    )
      throw new Error("invalid GitHub response");
    return result?.state === "OPEN"
      ? []
      : [
          `${path}:${line}: swarmready-lint(marker-issues): issue #${issue} is closed or missing. Open or reopen the issue, or remove the exception and restore the test.`,
        ];
  });
}

function ciRepository(): string[] {
  if ((process.env.GITHUB_TOKEN?.trim() ?? "") === "")
    throw new Error("Set GITHUB_TOKEN to a token with issues read access in CI.");
  const repository = process.env.GITHUB_REPOSITORY?.split("/");
  if (
    repository?.length !== 2 ||
    (repository[0]?.trim() ?? "") === "" ||
    (repository[1]?.trim() ?? "") === ""
  )
    throw new Error("Set GITHUB_REPOSITORY to owner/repository in CI.");
  return repository;
}

async function main(): Promise<void> {
  if (process.env.CI !== "true") return;
  const repository = ciRepository();
  const root = repositoryRoot();
  const files = gitFiles(root).filter((file) => testFile.test(file));
  const found = files.flatMap((file) => markers(file, readFileSync(`${root}/${file}`, "utf8")));
  const oversized = found.filter(({ issue }) => BigInt(issue) > 2_147_483_647n);
  const eligible = found.filter(({ issue }) => BigInt(issue) <= 2_147_483_647n);
  const issues = [...new Set(eligible.map(({ issue }) => issue))];
  const errors = oversized.map(
    ({ path, line, issue }) =>
      `${path}:${line}: swarmready-lint(marker-issues): issue #${issue} is missing. Open an issue with a valid number or remove the exception and restore the test.`,
  );
  if (issues.length === 0) {
    for (const error of errors) console.error(error);
    if (errors.length > 0) process.exitCode = 1;
    return;
  }
  const result = await runCommandAsync(
    "gh",
    [
      "api",
      "graphql",
      "-f",
      `query=${query(issues)}`,
      "-f",
      `owner=${repository[0]}`,
      "-f",
      `name=${repository[1]}`,
    ],
    root,
    30_000,
  );
  if (result.status !== 0 && result.stdout.trim() === "") throw new Error("GitHub query failed");
  const response: unknown = JSON.parse(result.stdout);
  if (result.status !== 0 && (response as { errors?: unknown }).errors === undefined)
    throw new Error("GitHub query failed");
  errors.push(...failures(eligible, issues, response));
  for (const error of errors) console.error(error);
  if (errors.length) process.exitCode = 1;
}

if (import.meta.main) {
  try {
    await main();
  } catch {
    console.error(
      "swarmready-lint(marker-issues): could not verify marker issues. Check GITHUB_TOKEN, GITHUB_REPOSITORY, gh, and GitHub connectivity, then rerun pnpm lint.",
    );
    process.exitCode = 1;
  }
}
