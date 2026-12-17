import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Preloaded by the test scripts (`node --import`). Tests and the processes
// their descendants that inherit the environment use this private directory
// for evidence configuration, default roots and fixtures.
// Resolve TMPDIR first: join() collapses "link/.." lexically, which can name
// a different directory than the kernel resolves.
const temp = realpathSync(tmpdir());
const dir = mkdtempSync(join(temp, "swarmready-test-home-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
for (const [name, path] of [
  ["XDG_STATE_HOME", join(dir, "state")],
  ["XDG_CONFIG_HOME", join(dir, "config")],
] as const) {
  mkdirSync(path, { mode: 0o700 });
  process.env[name] = path;
}
process.env.TMPDIR = dir;
process.env.AGENT_EVIDENCE_ROOT_WITHIN = dir;
process.env.AGENT_EVIDENCE_NO_BACKGROUND_PRUNE = "1";
delete process.env.AGENT_EVIDENCE_ROOT;
delete process.env.AGENT_EVIDENCE_CONFIG;
// In-process proof that this module ran: an environment copied from a
// preloaded run cannot set it.
Object.defineProperty(globalThis, Symbol.for("swarmready.testIsolation"), {
  value: Object.freeze({ home: dir, temp }),
});
