import { join, resolve } from "node:path";

import { ToolError } from "../shared/output.ts";
import { isInside } from "../shared/path-identity.ts";

function defaultRoot(): string {
  const state = process.env.XDG_STATE_HOME;
  if (state !== undefined && state !== "") return join(state, "agent-evidence");
  const home = process.env.HOME;
  if (home === undefined || home === "")
    throw new ToolError(
      "EVIDENCE_CONFIG",
      "Cannot resolve the default evidence root without HOME or XDG_STATE_HOME.",
      "Set AGENT_EVIDENCE_ROOT to an owned directory outside Git worktrees.",
    );
  const relative = process.platform === "darwin" ? "Library/Application Support" : ".local/state";
  return join(home, relative, "agent-evidence");
}

function inside(root: string, boundary: string): boolean {
  try {
    return isInside(root, boundary);
  } catch {
    // A missing boundary, dangling symlink or unreadable path cannot prove containment.
    return false;
  }
}

export function resolveStoreRoot(configuredRoot?: string | null): string {
  const root = resolve(process.env.AGENT_EVIDENCE_ROOT ?? configuredRoot ?? defaultRoot());
  const boundary = process.env.AGENT_EVIDENCE_ROOT_WITHIN;
  if (boundary !== undefined && !inside(root, boundary))
    throw new ToolError(
      "EVIDENCE_ROOT_OUTSIDE_BOUNDARY",
      "Evidence root " +
        JSON.stringify(root) +
        " is outside or cannot be resolved within " +
        JSON.stringify(boundary) +
        ".",
      "Use an existing boundary directory and set AGENT_EVIDENCE_ROOT=" +
        JSON.stringify(join(boundary, "store")) +
        " or another path inside it.",
    );
  return root;
}
