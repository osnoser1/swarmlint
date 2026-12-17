import { homedir } from "node:os";
import { join, resolve } from "node:path";

export function resolveStoreRoot(configuredRoot?: string | null): string {
  const state =
    (process.env.XDG_STATE_HOME === "" ? undefined : process.env.XDG_STATE_HOME) ??
    join(homedir(), process.platform === "darwin" ? "Library/Application Support" : ".local/state");
  return resolve(
    process.env.AGENT_EVIDENCE_ROOT ?? configuredRoot ?? join(state, "agent-evidence"),
  );
}
