import { inspectGit, inspectGithub } from "./git.ts";

export interface Pull {
  number: number;
  repository: string;
  branch: string;
  state: "open" | "merged" | "closed" | "unknown";
  head: string;
  labels: string[];
  labelsComplete: boolean;
}
export interface Observation {
  pulls: Pull[];
  complete: boolean;
  observedAt: number;
  expiresAt: number;
  upstream: "present" | "deleted" | "unknown";
  retained_head_sha?: string;
}
export interface Forge {
  repository: string;
  maxAgeMs: number;
  now(): number;
  lookup(branch: string): Observation;
}

export function matches(pull: Pull, repository: string, branch: string): boolean {
  return pull.repository.toLowerCase() === repository.toLowerCase() && pull.branch === branch;
}

export function advertisedRefs(bytes: Buffer): Map<string, string> {
  const refs = new Map<string, string>();
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  for (const line of text.split("\n")) {
    if (!line) continue;
    const [sha, ref, ...rest] = line.split("\t");
    if (
      sha === undefined ||
      ref === undefined ||
      rest.length ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(sha) ||
      refs.has(ref)
    )
      throw new Error("Invalid remote response");
    refs.set(ref, sha);
  }
  return refs;
}

interface GithubPull {
  number: number;
  headRepositoryOwner: { login: string };
  headRepository: { name: string };
  headRefName: string;
  headRefOid: string;
  state: string;
  labels: { name: string }[];
}
function decodePull(row: GithubPull): Pull {
  const { login } = row.headRepositoryOwner;
  const { name } = row.headRepository;
  if (typeof login !== "string" || !login || typeof name !== "string" || !name)
    throw new Error("Missing head repository");
  return {
    number: row.number,
    repository: login + "/" + name,
    branch: row.headRefName,
    head: row.headRefOid,
    state:
      row.state === "OPEN"
        ? "open"
        : row.state === "MERGED"
          ? "merged"
          : row.state === "CLOSED"
            ? "closed"
            : "unknown",
    labels: row.labels.map((label) => label.name),
    labelsComplete: row.labels.length < 100,
  };
}

export function github(
  repository: string,
  timeout: number,
  maxAgeMs: number,
  now = Date.now,
  gh = (args: string[]) => inspectGithub(args, timeout),
  git = inspectGit,
): Forge {
  return {
    repository,
    maxAgeMs,
    now,
    lookup(branch) {
      const observedAt = now();
      const result: Observation = {
        observedAt,
        expiresAt: observedAt + maxAgeMs,
        pulls: [],
        complete: false,
        upstream: "unknown",
      };
      const rows: unknown = JSON.parse(
        gh([
          "pr",
          "list",
          "--repo",
          "github.com/" + repository,
          "--state",
          "all",
          "--head",
          branch,
          "--limit",
          "100",
          "--json",
          "number,state,headRefOid,headRefName,headRepository,headRepositoryOwner,labels",
        ]),
      );
      if (!Array.isArray(rows) || rows.length >= 100) return result;
      result.pulls = rows.map(decodePull);
      result.complete = true;
      const candidates = result.pulls.filter((p) => matches(p, repository, branch));
      const pull = candidates[0];
      if (
        !pull ||
        candidates.length !== 1 ||
        pull.state === "open" ||
        !Number.isSafeInteger(pull.number)
      )
        return result;
      const upstream = "refs/heads/" + branch,
        retained = "refs/pull/" + pull.number + "/head";
      // Outside the checkout, local URL rewrites cannot redirect the verified GitHub identity.
      const refs = advertisedRefs(
        git(
          "/",
          ["ls-remote", "--refs", "https://github.com/" + repository + ".git", upstream, retained],
          timeout,
        ),
      );
      result.upstream = refs.has(upstream) ? "present" : "deleted";
      const sha = refs.get(retained);
      if (result.upstream === "deleted" && sha !== undefined) result.retained_head_sha = sha;
      return result;
    },
  };
}
