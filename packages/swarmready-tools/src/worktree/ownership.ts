import { resolve } from "node:path";

import { isTimestamp } from "../shared/files.ts";
import { shellQuote } from "../shared/output.ts";
import type { Options, Context } from "./gate.ts";
import { requireProgram, resolveProgram } from "./git-program.ts";
import { adapter, outside } from "./git.ts";
import type { StallWitnessProvider } from "./platform.ts";
import { configWitnessScope } from "./stall-witness.ts";

type RecordValue = Record<string, unknown>;
function record(value: unknown): value is RecordValue {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function text(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim() !== "" &&
    !value.includes("\0") &&
    !value.includes("\n") &&
    !value.includes("\r")
  );
}
function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
async function read(path: string): Promise<unknown> {
  return JSON.parse(await outside("record", path)) as unknown;
}
interface Claim {
  state: "active" | "unknown" | "clear";
  path?: string;
  admin_dir?: string;
  branch?: string;
  pr?: { repo: string; head_sha: string };
}
async function validClaim(
  value: unknown,
  length: number,
  realPath: (path: string) => Promise<string>,
) {
  if (
    !record(value) ||
    !text(value.owner_ref) ||
    !["active", "unknown", "clear"].some((state) => state === value.state)
  )
    return false;
  const keys = Object.keys(value).filter((key) => key !== "state" && key !== "owner_ref");
  if (keys.length !== 1) return false;
  const [key] = keys;
  if (key === "path" || key === "admin_dir") {
    const path = value[key];
    return text(path) && (await realPath(path)) === path;
  }
  if (key === "branch") {
    if (!text(value.branch) || !value.branch.startsWith("refs/heads/")) return false;
    const ref = value.branch;
    // Full refs follow Git check-ref-format (without --branch shorthand expansion).
    return (
      !ref.endsWith(".") &&
      !ref.includes("..") &&
      !ref.includes("@{") &&
      !/[ ~^:?*[\\]/u.test(ref) &&
      !Array.from(ref).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) &&
      ref
        .split("/")
        .every((part) => part !== "" && !part.startsWith(".") && !part.endsWith(".lock"))
    );
  }
  const { pr } = value;
  return (
    key === "pr" &&
    record(pr) &&
    text(pr.forge) &&
    text(pr.repo) &&
    (text(pr.id) || positive(pr.id)) &&
    text(pr.head_sha) &&
    (length === 40 || length === 64) &&
    pr.head_sha.length === length &&
    /^[0-9a-f]+$/iu.test(pr.head_sha)
  );
}

async function validate(
  data: unknown,
  repo: string,
  required: string[],
  length: number,
  realPath: (path: string) => Promise<string>,
) {
  if (
    !record(data) ||
    data.repo !== repo ||
    data.complete !== true ||
    !Array.isArray(data.sources) ||
    !Array.isArray(data.claims) ||
    !isTimestamp(data.observed_at) ||
    !isTimestamp(data.valid_until)
  )
    return;
  const ids = new Set<string>();
  for (const source of data.sources) {
    if (
      !record(source) ||
      Object.keys(source).length !== 2 ||
      !text(source.id) ||
      ids.has(source.id) ||
      source.status !== "ok"
    )
      return;
    ids.add(source.id);
  }
  if (!required.every((id) => ids.has(id))) return;
  const claims: Claim[] = [];
  for (const claim of data.claims) {
    if (!(await validClaim(claim, length, realPath))) return;
    claims.push(claim as Claim);
  }
  return { claims, observed: Date.parse(data.observed_at), until: Date.parse(data.valid_until) };
}

export interface Ownership {
  mode: "none" | "snapshot" | "unknown";
  next: string;
  check(
    context: Pick<Context, "entry" | "target"> & { admin: string | undefined },
  ): "active" | "unknown" | "clear";
}

export async function ownershipPass(
  options: Options,
  length: number,
  witness?: StallWitnessProvider,
  repoScope?: string,
): Promise<Ownership> {
  const { ownership } = options;
  if (ownership === "none") return { mode: "none", next: "", check: () => "clear" };
  let next = "swarmready help worktree";
  const unknown = (): Ownership => ({ mode: "unknown", next, check: () => "unknown" });
  if (ownership === undefined) return unknown();
  const claimScope = repoScope ?? configWitnessScope(ownership);
  const readConfig = (path: string) =>
    witness === undefined
      ? read(path)
      : witness.wrapHelper(configWitnessScope(path), () => read(path));
  const resolveClaimPath = (path: string) =>
    witness === undefined
      ? outside("real", path)
      : witness.wrapHelper(claimScope, () => outside("real", path));
  const resolveAdapter = (commandName: string) => {
    const scope = commandName.includes("/") ? configWitnessScope(commandName) : claimScope;
    return witness === undefined
      ? resolveProgram(commandName)
      : witness.wrapHelper(scope, () => resolveProgram(commandName));
  };
  try {
    next = "cat " + shellQuote(ownership);
    const config = await readConfig(ownership);
    if (!record(config)) return unknown();
    const { repo, requiredSources, maxAgeMs, command, file, timeoutMs } = config;
    if (
      !text(repo) ||
      !Array.isArray(requiredSources) ||
      !requiredSources.length ||
      !requiredSources.every(text) ||
      !positive(maxAgeMs)
    )
      return unknown();
    let data: unknown;
    if (text(file) && command === undefined) {
      const path = resolve(file);
      next = "cat " + shellQuote(path);
      data = await readConfig(path);
    } else if (
      file === undefined &&
      Array.isArray(command) &&
      command.length &&
      command.every(text) &&
      positive(timeoutMs)
    ) {
      const argv = command.map((arg) => (arg === "{repo-dir}" ? options.repo : arg));
      next = argv.map(shellQuote).join(" ");
      const program = requireProgram(await resolveAdapter(argv[0] ?? ""));
      data = await adapter(program, argv.slice(1), timeoutMs);
    } else return unknown();
    const snapshot = await validate(data, repo, requiredSources, length, resolveClaimPath);
    if (!snapshot) return unknown();
    const { claims, observed, until } = snapshot;
    const clock = options.now ?? Date.now;
    // Check again for each checkout because the batch can outlive the observation.
    const fresh = (now: number) =>
      observed <= now &&
      now < until &&
      now - observed <= maxAgeMs &&
      observed >= (options.releasedAt ?? -Infinity);
    if (!fresh(clock())) return unknown();
    return {
      mode: "snapshot",
      next,
      check({ entry, target, admin }) {
        if (!fresh(clock())) return "unknown";
        let state: Claim["state"] | undefined;
        for (const claim of claims) {
          if (claim.admin_dir !== undefined && admin === undefined) return "unknown";
          if (!(
            (target !== undefined &&
              (claim.path === target || claim.path?.startsWith(target + "/") === true)) ||
            (admin !== undefined && claim.admin_dir === admin) ||
            (entry.branch !== null && claim.branch === "refs/heads/" + entry.branch) ||
            (claim.pr?.repo.toLowerCase() === repo.toLowerCase() &&
              claim.pr.head_sha.toLowerCase() === entry.head)
          ))
            continue;
          if (state !== undefined && state !== claim.state) return "unknown";
          state = claim.state;
        }
        return state ?? "clear";
      },
    };
  } catch {
    return unknown();
  }
}
