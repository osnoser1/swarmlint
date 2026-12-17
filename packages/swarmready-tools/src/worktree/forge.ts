import { shellQuote } from "../shared/output.ts";
import { requireProgram, resolveProgram } from "./git-program.ts";
import { inspectGithub } from "./git.ts";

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
  next?: string;
}
export interface Forge {
  repository: string;
  maxAgeMs: number;
  now(): number;
  lookup(branch: string): Observation | Promise<Observation>;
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
  headRepositoryOwner: { login: string } | null;
  headRepository: { name: string } | null;
  headRefName: string;
  headRefOid: string;
  state: string;
  labels: { name: string }[];
}
function decodePull(row: GithubPull): Pull {
  const login = row.headRepositoryOwner?.login;
  const name = row.headRepository?.name;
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
  lookup?: (args: string[]) => Promise<string>,
): Forge {
  const program = lookup === undefined ? resolveProgram("gh").catch(() => undefined) : undefined;
  const gh =
    lookup ?? (async (args) => inspectGithub(requireProgram(await program), args, timeout));
  return {
    repository,
    maxAgeMs,
    now,
    async lookup(branch) {
      const observedAt = now();
      const result: Observation = {
        observedAt,
        expiresAt: observedAt + maxAgeMs,
        pulls: [],
        complete: false,
        upstream: "unknown",
      };
      const rows: unknown = JSON.parse(
        await gh([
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
      result.pulls = rows
        .filter(
          (row: GithubPull) =>
            row.headRepository !== null ||
            row.headRepositoryOwner !== null ||
            (row.state !== "CLOSED" && row.state !== "MERGED"),
        )
        .map(decodePull);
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
      // GitHub can return null for a retained pull ref through GraphQL.
      // The Git refs REST API exposes it under the same authenticated host.
      async function query(path: string) {
        const args = ["api", "--hostname", "github.com", "repos/" + repository + "/git/" + path];
        result.next = "gh " + args.map(shellQuote).join(" ");
        return JSON.parse(await gh(args)) as unknown;
      }
      try {
        const path = branch
          .split("/")
          .map((part) => encodeURIComponent(part))
          .join("/");
        const refs = await query("matching-refs/heads/" + path);
        if (!Array.isArray(refs) || !refs.every(validRef)) return result;
        const exact = refs.filter((ref) => ref.ref === "refs/heads/" + branch);
        if (exact.length === 1) result.upstream = "present";
        else if (exact.length === 0) {
          result.upstream = "deleted";
          const ref = "pull/" + pull.number + "/head";
          const retained = await query("ref/" + ref);
          if (validRef(retained) && retained.ref === "refs/" + ref)
            result.retained_head_sha = retained.object.sha;
        }
      } catch {
        return result;
      }
      return result;
    },
  };
}
interface Ref {
  ref: string;
  object: { type: string; sha: string };
}
function validRef(value: unknown): value is Ref {
  const ref = value as Partial<Ref>;
  return (
    value !== null &&
    typeof ref.ref === "string" &&
    ref.object?.type === "commit" &&
    typeof ref.object.sha === "string" &&
    /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(ref.object.sha)
  );
}
