import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { IsolateEvidenceEnvOptions, IsolatedEvidenceEnv } from "./types.ts";

const keys = [
  "AGENT_EVIDENCE_ROOT",
  "AGENT_EVIDENCE_ROOT_WITHIN",
  "XDG_STATE_HOME",
  "XDG_CONFIG_HOME",
  "AGENT_EVIDENCE_CONFIG",
] as const;

export function isolateEvidenceEnv(options: IsolateEvidenceEnvOptions = {}): IsolatedEvidenceEnv {
  const owned = options.dir === undefined;
  let dir: string;
  if (options.dir === undefined) {
    dir = mkdtempSync(join(realpathSync(tmpdir()), "agent-evidence-test-"));
  } else {
    mkdirSync(options.dir, { recursive: true, mode: 0o700 });
    dir = realpathSync(options.dir);
  }
  const root = join(dir, "store");
  const state = join(dir, "state");
  const config = join(dir, "config");
  mkdirSync(state, { recursive: true, mode: 0o700 });
  mkdirSync(config, { recursive: true, mode: 0o700 });
  const env = {
    AGENT_EVIDENCE_ROOT: root,
    AGENT_EVIDENCE_ROOT_WITHIN: dir,
    XDG_STATE_HOME: state,
    XDG_CONFIG_HOME: config,
    AGENT_EVIDENCE_CONFIG: "",
  };
  const apply = options.apply !== false;
  const previous = new Map<string, string | undefined>();
  if (apply) {
    for (const key of keys) {
      previous.set(key, process.env[key]);
      process.env[key] = env[key];
    }
  }
  let cleaned = false;
  return {
    dir,
    root,
    env,
    cleanup() {
      if (cleaned) return;
      cleaned = true;
      if (apply) {
        for (const key of keys) {
          const prior = previous.get(key);
          if (prior === undefined) delete process.env[key];
          else process.env[key] = prior;
        }
      }
      if (owned) rmSync(dir, { recursive: true, force: true });
    },
  };
}
