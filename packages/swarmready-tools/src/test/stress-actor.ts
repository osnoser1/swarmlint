import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import type { Hooks } from "../evidence/ingest.ts";
import { makeStore } from "../evidence/store.ts";
import type { RepoEvidenceStore, EvidenceStore, CommittedRun } from "../evidence/types.ts";
import { ToolError } from "../shared/index.ts";

delete process.env.AGENT_EVIDENCE_ROOT;
process.env.AGENT_EVIDENCE_NO_BACKGROUND_PRUNE = "1";

export interface Fixture {
  dir: string;
  repo: string;
  anchor: string;
}

export function store(dir: string, hooks?: Hooks): EvidenceStore {
  return makeStore(
    {
      root: join(dir, "store"),
      policy: {
        inspectPath() {},
        inspector() {
          return { update() {}, finish() {} };
        },
      },
      quotas: { diskHeadroomBytes: 0 },
      pendingMarkerThreshold: 1024,
    },
    hooks,
  );
}

export const changeRequest = "pr-401";
export function put(
  repo: RepoEvidenceStore,
  dir: string,
  id: number,
  keyed: boolean,
): Promise<CommittedRun> {
  return repo.putFiles(
    {
      producer: "stress",
      actor: { agentRunId: (keyed ? "key-" : "plain-") + id },
      base: dir,
      changeRequest,
      ...(keyed
        ? { idempotencyKey: "key-" + id, pin: { ref: "keep-" + id, reason: "stress" } }
        : {}),
    },
    [id % 2 === 0 ? "shared" : "unique-" + id],
  );
}

interface Job extends Fixture {
  id: number;
  role: string;
  kill?: string;
}

// TODO(#464): register maintenance actors here once their API lands.
type Actor = (job: Job, repo: RepoEvidenceStore) => Promise<string[]>;
const actors: Record<string, Actor> = {
  async writer({ dir, id }, repo) {
    const keyed = await put(repo, dir, id, true);
    const plain = await put(repo, dir, id, false);
    for (const run of [keyed, plain]) {
      for (const warning of run.warnings) {
        assert.equal(warning.code, "EVIDENCE_IN_PROGRESS", warning.message);
        process.send?.(warning.code);
      }
    }
    const runIds = [plain.runId];
    const pin = await repo.pin({ runIds, ref: "temporary", reason: "stress" });
    await repo.linkChangeRequest({ changeRequest: "pr-402", runIds });
    await repo.unpin(pin.pinId);
    return [keyed.runId, plain.runId];
  },
  async reader({ dir, anchor, id }, repo) {
    assert.ok((await repo.verify(anchor)).valid);
    const refs = await repo.findRefs({ worktree: join(dir, "checkout"), path: "proof" });
    const ref = refs.find((r) => r.runId === anchor);
    assert.ok(ref);
    assert.ok((await repo.verifyRef(ref)).ok);
    assert.ok(
      (await repo.query({ changeRequest, limit: 500 })).runs.some((r) => r.runId === anchor),
    );
    const out = join(dir, "out-" + id);
    await repo.extract(anchor, out);
    assert.equal(readFileSync(join(out, "proof"), "utf8"), "anchor");
    await refresh(repo);
    return [];
  },
};

async function run(job: Job) {
  const actor = actors[job.role];
  assert.ok(actor);
  let attempt = 0;
  const repo = store(job.dir, {
    async checkpoint(step) {
      if (step === "receipt") attempt++;
      if (job.kill === "timer" && step === "stage") process.send?.("timer");
      // Keep the victim available if the timer outlasts the write.
      if (job.kill === "timer" && step === "indexed") await delay(30000);
      if (job.kill === step && attempt === (step === "linked" ? 2 : 1))
        process.kill(process.pid, "SIGKILL");
    },
  }).openRepo(job.repo);
  const ids = await actor(job, repo);
  process.send?.({ ids });
}

// During a refresh a stage may disappear between stat and readdir.
// Retry only this read, never a keyless mutation.
async function refresh(repo: RepoEvidenceStore) {
  for (let i = 0; ; i++) {
    try {
      await repo.size({ refresh: true });
      return;
    } catch (error) {
      if (
        !(error instanceof ToolError) ||
        i >= 4 ||
        !(
          error.code === "EVIDENCE_LOCK_TIMEOUT" ||
          (error.code === "EVIDENCE_IO" &&
            error.message.includes("ENOENT") &&
            error.message.includes("incoming"))
        )
      )
        throw error;
      process.send?.(error.code);
      await delay(10 * (i + 1));
    }
  }
}

if (import.meta.main) {
  process.once("message", (job: Job) => {
    void run(job);
  });
  process.send?.("ready");
}
