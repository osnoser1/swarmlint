import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Preloaded by the test scripts (`node --import`). Tests and the processes
// they spawn must never reach the host's evidence store or config: an
// evidence call that forgets its root resolves inside this private directory
// instead of the default store a host scheduler prunes.
const dir = mkdtempSync(join(tmpdir(), "swarmready-test-home-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
for (const [name, path] of [
  ["XDG_STATE_HOME", join(dir, "state")],
  ["XDG_CONFIG_HOME", join(dir, "config")],
] as const) {
  mkdirSync(path, { mode: 0o700 });
  process.env[name] = path;
}
process.env.AGENT_EVIDENCE_NO_BACKGROUND_PRUNE = "1";
delete process.env.AGENT_EVIDENCE_ROOT;
delete process.env.AGENT_EVIDENCE_CONFIG;
