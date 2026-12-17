import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Keep host evidence settings and the default store out of tests: point the
// loader at an empty config and the default root at a private directory, and
// turn off background pruning.
export function isolateEvidenceConfig(): void {
  const dir = mkdtempSync(join(tmpdir(), "evidence-config-"));
  process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "config.json");
  writeFileSync(file, '{"schemaVersion":1}\n', { mode: 0o600 });
  process.env.AGENT_EVIDENCE_CONFIG = file;
  process.env.XDG_CONFIG_HOME = dir;
  process.env.XDG_STATE_HOME = dir;
  process.env.AGENT_EVIDENCE_NO_BACKGROUND_PRUNE = "1";
  delete process.env.AGENT_EVIDENCE_ROOT;
}
