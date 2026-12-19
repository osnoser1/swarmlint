import { join, resolve } from "node:path";

import { ToolError } from "../shared/output.ts";
import { isInside } from "../shared/path-identity.ts";

function nonempty(value: string | undefined): string | undefined {
  return value === undefined || value === "" ? undefined : value;
}

export function detectedTestRunner(): string | undefined {
  if (nonempty(process.env.NODE_TEST_CONTEXT) !== undefined) return "NODE_TEST_CONTEXT";
  if (nonempty(process.env.NODE_TEST_WORKER_ID) !== undefined) return "NODE_TEST_WORKER_ID";
  if (nonempty(process.env.VITEST) !== undefined) return "VITEST";
  if (nonempty(process.env.JEST_WORKER_ID) !== undefined) return "JEST_WORKER_ID";
  if (process.env.NODE_ENV === "test") return "NODE_ENV=test";
  if (process.env.BUN_ENV === "test") return "BUN_ENV=test";
  if (nonempty(process.env.BUN_TEST) !== undefined) return "BUN_TEST";
  return undefined;
}

type RootOrigin = "env" | "options" | "config" | "xdg-state" | "home-default";

function selectRoot(
  configuredRoot: string | null | undefined,
  rootFromConfig: boolean,
): { raw: string; origin: RootOrigin } {
  const envRoot = nonempty(process.env.AGENT_EVIDENCE_ROOT);
  if (envRoot !== undefined) return { raw: envRoot, origin: "env" };
  if (configuredRoot !== undefined && configuredRoot !== null)
    return { raw: configuredRoot, origin: rootFromConfig ? "config" : "options" };
  const state = nonempty(process.env.XDG_STATE_HOME);
  if (state !== undefined) return { raw: join(state, "agent-evidence"), origin: "xdg-state" };
  const home = nonempty(process.env.HOME);
  if (home === undefined)
    throw new ToolError(
      "EVIDENCE_CONFIG",
      "Cannot resolve the default evidence root without HOME or XDG_STATE_HOME.",
      "Set AGENT_EVIDENCE_ROOT to an owned directory outside Git worktrees.",
    );
  const relative = process.platform === "darwin" ? "Library/Application Support" : ".local/state";
  return { raw: join(home, relative, "agent-evidence"), origin: "home-default" };
}

function inside(root: string, boundary: string): boolean {
  try {
    return isInside(root, boundary);
  } catch {
    // A missing boundary, dangling symlink or unreadable path cannot prove containment.
    return false;
  }
}

export function resolveStoreRoot(configuredRoot?: string | null, rootFromConfig = false): string {
  const { raw, origin } = selectRoot(configuredRoot, rootFromConfig);
  const root = resolve(raw);
  const boundary = process.env.AGENT_EVIDENCE_ROOT_WITHIN;
  if (boundary !== undefined) {
    if (!inside(root, boundary))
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
  const runner = detectedTestRunner();
  if (
    runner !== undefined &&
    process.env.AGENT_EVIDENCE_ALLOW_UNBOUNDED_IN_TESTS !== "1" &&
    (origin === "config" || origin === "home-default")
  ) {
    const source = origin === "config" ? "configuration" : "the default HOME path";
    throw new ToolError(
      "EVIDENCE_ROOT_OUTSIDE_BOUNDARY",
      "Refusing unbounded evidence root " +
        JSON.stringify(root) +
        " from " +
        source +
        " under test runner (" +
        runner +
        ").",
      "Set AGENT_EVIDENCE_ROOT_WITHIN and AGENT_EVIDENCE_ROOT to a temporary directory.",
    );
  }
  return root;
}
