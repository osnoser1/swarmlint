import { shellQuote } from "../../shared/output.ts";
import { advertisedRefs } from "../forge.ts";
import type { Context, Failure, Gate } from "../gate.ts";

function lines(bytes: Buffer) {
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes).split("\n").filter(Boolean);
}

// Invert exact and single-wildcard fetch mappings. Reject overlapping destinations.
function serverRef(specs: string[], tracking: string) {
  const sources: string[] = [];
  for (const spec of specs) {
    const [source, destination] = spec.replace(/^\+/u, "").split(":");
    if (source === undefined || destination === undefined || !source.startsWith("refs/"))
      return undefined;
    const [prefix = "", suffix] = destination.split("*");
    if (suffix === undefined) {
      if (destination === tracking) sources.push(source);
    } else if (
      tracking.startsWith(prefix) &&
      tracking.endsWith(suffix) &&
      tracking.length > prefix.length + suffix.length
    ) {
      const part = tracking.slice(prefix.length, tracking.length - suffix.length);
      sources.push(source.replace("*", () => part));
    }
  }
  return sources.length === 1 ? sources[0] : undefined;
}

function commits({ entry, git }: Context) {
  const refs = lines(git(entry.path, ["for-each-ref", "--format=%(objectname)", "refs/worktree/"]));
  const result = new Set<string>(refs);
  if (entry.branch === null) result.add(entry.head);
  return result;
}

function contains({ git, options }: Context, sha: string, tip: string) {
  try {
    git(options.repo, ["merge-base", "--is-ancestor", sha, tip]);
    return true;
  } catch {
    return false;
  }
}

function batch(contexts: Context[]) {
  const failures = new Map<Context, Failure>();
  const first = contexts[0];
  if (!first) return failures;
  const {
    git,
    gitRepo,
    options: { repo, trustedRemotes, lookupTimeoutMs = 15000 },
  } = first;
  const needed = new Map<Context, Set<string>>();
  const tracking = new Map<string, string[]>();
  for (const context of contexts) {
    try {
      const shas = commits(context);
      for (const sha of shas) {
        if (!tracking.has(sha))
          tracking.set(
            sha,
            lines(
              git(repo, [
                "for-each-ref",
                "--contains=" + sha,
                "--format=%(refname)%09%(objectname)",
                "refs/remotes/",
              ]),
            ),
          );
      }
      if (shas.size) needed.set(context, shas);
    } catch {
      failures.set(context, {
        reason: "unpublished-commit",
        next: "git -C " + shellQuote(context.entry.path) + " for-each-ref refs/worktree/",
      });
    }
  }
  const retries = new Map<string, string>();
  for (const [remote, url] of trustedRemotes ?? []) {
    if (!needed.size || !/^[\w][\w.-]*$/u.test(remote)) continue;
    try {
      if (!git(repo, ["remote", "get-url", "--all", remote]).equals(Buffer.from(url + "\n")))
        continue;
      const specs = lines(git(repo, ["config", "--get-all", "remote." + remote + ".fetch"]));
      const candidates: { sha: string; ref: string; tip: string }[] = [];
      for (const [sha, rows] of tracking) {
        for (const row of rows) {
          const [trackingRef, tip] = row.split("\t");
          if (trackingRef === undefined || tip === undefined) continue;
          const ref = serverRef(specs, trackingRef);
          if (ref !== undefined) candidates.push({ sha, ref, tip });
        }
      }
      const patterns = [...new Set(candidates.map((c) => c.ref))].sort();
      if (!patterns.length) continue;
      const args = ["ls-remote", "--refs", remote, ...patterns];
      const next = gitRepo + " " + args.map(shellQuote).join(" ");
      for (const { sha } of candidates) retries.set(sha, next);
      const advertised = advertisedRefs(git(repo, args, lookupTimeoutMs));
      for (const { sha, ref, tip } of candidates) {
        const current = advertised.get(ref);
        if (current !== undefined && (current === tip || contains(first, sha, current))) {
          for (const shas of needed.values()) shas.delete(sha);
        }
      }
    } catch {
      continue;
    }
  }
  for (const [context, shas] of needed) {
    for (const sha of shas) {
      failures.set(context, {
        reason: "unpublished-commit",
        next: retries.get(sha) ?? gitRepo + " branch -r --contains " + sha,
      });
      break;
    }
  }
  return failures;
}
export const gate: Gate = {
  order: 210,
  reasons: ["unpublished-commit"],
  batch,
  check: () => undefined,
};
