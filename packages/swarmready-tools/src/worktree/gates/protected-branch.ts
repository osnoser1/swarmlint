import type { Gate, Options, Context } from "../gate.ts";

// Match full refs. A star spans slashes as well as branch name characters.
function matches(pattern: string, ref: string) {
  const pieces = pattern.split("*");
  const prefix = pieces.shift() ?? "";
  if (!ref.startsWith(prefix)) return false;
  if (!pieces.length) return ref === prefix;
  const suffix = pieces.pop() ?? "";
  let offset = prefix.length;
  for (const piece of pieces) {
    const index = ref.indexOf(piece, offset);
    if (index < 0) return false;
    offset = index + piece.length;
  }
  return ref.endsWith(suffix) && offset <= ref.length - suffix.length;
}

// Verify the caller-supplied policy once per inventory, independently of checkout count.
export function validPolicy(options: Options, git: Context["git"]): boolean {
  const { repo, defaultBranch, refs, patterns } = options;
  if (
    defaultBranch === undefined ||
    defaultBranch.startsWith("-") ||
    defaultBranch.startsWith("refs/")
  )
    return false;
  try {
    const names = [
      "refs/heads/" + defaultBranch,
      ...refs,
      ...patterns.map((pattern) => pattern.replaceAll("*", "x")),
    ];
    for (const name of names) {
      if (!name.startsWith("refs/heads/")) return false;
      git(repo, ["check-ref-format", name]);
    }
    return true;
  } catch {
    return false;
  }
}

export const gate: Gate = {
  order: 50,
  check({ entry, options, next }) {
    const { defaultBranch, refs, patterns } = options;
    if (defaultBranch === undefined) return { reason: "unverified-policy", next };
    if (entry.branch === null) return undefined;
    if (entry.branch === defaultBranch) return { reason: "default-branch", next };
    const ref = "refs/heads/" + entry.branch;
    if (refs.includes(ref) || patterns.some((pattern) => matches(pattern, ref)))
      return { reason: "protected-branch", next };
    return undefined;
  },
};
