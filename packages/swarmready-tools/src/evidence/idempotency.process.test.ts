import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { fingerprint, ToolError } from "../shared/index.ts";
import { isolateEvidenceConfig } from "../test/evidence-env.ts";
import { createEvidenceStore, type SensitivityPolicy, type StoreConfig } from "./index.ts";

isolateEvidenceConfig();

const policy: SensitivityPolicy = {
  inspectPath() {},
  inspector() {
    return { update() {}, finish() {} };
  },
};

function code(expected: string) {
  return (error: unknown) =>
    error instanceof ToolError && error.code === expected && error.nextAction.length > 0;
}

function isolatedRepoFixture(t: TestContext) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "evidence-actor-")));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, "store");
  const stateHome = join(temp, "state");
  const configHome = join(temp, "config");
  mkdirSync(stateHome, { mode: 0o700 });
  mkdirSync(configHome, { mode: 0o700 });
  const envKeys = [
    "AGENT_EVIDENCE_ROOT",
    "AGENT_EVIDENCE_ROOT_WITHIN",
    "XDG_STATE_HOME",
    "XDG_CONFIG_HOME",
    "AGENT_EVIDENCE_RUN_ID",
    "AGENT_EVIDENCE_SESSION_ID",
    "AO_RUN_ID",
    "T3CODE_THREAD_ID",
  ] as const;
  const saved = new Map<string, string | undefined>();
  for (const key of envKeys) saved.set(key, process.env[key]);
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.AGENT_EVIDENCE_ROOT = root;
  process.env.AGENT_EVIDENCE_ROOT_WITHIN = temp;
  process.env.XDG_STATE_HOME = stateHome;
  process.env.XDG_CONFIG_HOME = configHome;
  delete process.env.AGENT_EVIDENCE_RUN_ID;
  delete process.env.AGENT_EVIDENCE_SESSION_ID;
  delete process.env.AO_RUN_ID;
  delete process.env.T3CODE_THREAD_ID;

  const worktree = join(temp, "checkout");
  mkdirSync(worktree);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: worktree, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  const commit = (message: string) =>
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test",
      "-c",
      "commit.gpgSign=false",
      "commit",
      "--allow-empty",
      "-qm",
      message,
    );
  commit("initial");
  const config: StoreConfig = { policy, quotas: { diskHeadroomBytes: 0 } };
  const store = createEvidenceStore(config).openRepo({ worktree });
  const base = join(root, "v2", store.repo);
  return { temp, root, worktree, config, store, base, git, commit };
}

void test("idempotency replays across different actors (env and explicit) while preserving first actor", async (t) => {
  const { worktree, store, base } = isolatedRepoFixture(t);
  writeFileSync(join(worktree, "artifact.txt"), "hello");

  // putFiles: env actor changes, then explicit actor option changes
  process.env.AGENT_EVIDENCE_RUN_ID = "env-run-1";
  process.env.AGENT_EVIDENCE_SESSION_ID = "env-sess-1";
  const putFirst = await store.putFiles({ producer: "proof", idempotencyKey: "same-put" }, [
    "artifact.txt",
  ]);
  assert.equal(putFirst.manifest.actor.agentRunId, "env-run-1");
  assert.equal(putFirst.manifest.actor.sessionId, "env-sess-1");

  process.env.AGENT_EVIDENCE_RUN_ID = "env-run-2";
  process.env.AGENT_EVIDENCE_SESSION_ID = "env-sess-2";
  const putEnvRetry = await store.putFiles({ producer: "proof", idempotencyKey: "same-put" }, [
    "artifact.txt",
  ]);
  assert.equal(putEnvRetry.runId, putFirst.runId);
  assert.deepEqual(putEnvRetry.manifest.actor, putFirst.manifest.actor);

  const putExplicitRetry = await store.putFiles(
    {
      producer: "proof",
      idempotencyKey: "same-put",
      actor: {
        agentRunId: "explicit-run",
        sessionId: "explicit-sess",
        harness: "other-harness",
        role: "reviewer",
      },
    },
    ["artifact.txt"],
  );
  assert.equal(putExplicitRetry.runId, putFirst.runId);
  assert.deepEqual(putExplicitRetry.manifest.actor, putFirst.manifest.actor);
  assert.equal(readdirSync(join(base, "runs")).length, 1);

  // withDurableRun: explicit actor + env actor changes
  let calls = 0;
  const durFirst = await store.withDurableRun(
    {
      producer: "proof",
      idempotencyKey: "same-durable",
      actor: { agentRunId: "dur-1", sessionId: "sess-a", harness: "h1", role: "impl" },
    },
    async ({ dir }) => {
      writeFileSync(join(dir, "out.txt"), "durable");
      return ++calls;
    },
  );
  assert.equal(calls, 1);
  assert.equal(durFirst.result, 1);

  process.env.AGENT_EVIDENCE_RUN_ID = "env-run-3";
  process.env.AGENT_EVIDENCE_SESSION_ID = "env-sess-3";
  const durRetry = await store.withDurableRun(
    {
      producer: "proof",
      idempotencyKey: "same-durable",
      actor: { agentRunId: "dur-2", sessionId: "sess-b", harness: "h2", role: "review" },
    },
    async () => ++calls,
  );
  assert.equal(calls, 1);
  assert.equal(durRetry.runId, durFirst.runId);
  assert.equal(durRetry.result, 1);
  assert.deepEqual(durRetry.manifest.actor, durFirst.manifest.actor);
  assert.equal(readdirSync(join(base, "runs")).length, 2);
});

void test("idempotency mismatches when HEAD changes", async (t) => {
  const { worktree, store, commit } = isolatedRepoFixture(t);
  writeFileSync(join(worktree, "artifact.txt"), "hello");
  await store.putFiles({ producer: "proof", idempotencyKey: "head-put" }, ["artifact.txt"]);
  await store.withDurableRun({ producer: "proof", idempotencyKey: "head-dur" }, async () => "ok");

  commit("second");

  await assert.rejects(
    store.putFiles({ producer: "proof", idempotencyKey: "head-put" }, ["artifact.txt"]),
    code("EVIDENCE_IDEMPOTENCY_MISMATCH"),
  );
  await assert.rejects(
    store.withDurableRun({ producer: "proof", idempotencyKey: "head-dur" }, async () => "ok"),
    code("EVIDENCE_IDEMPOTENCY_MISMATCH"),
  );
});

void test("idempotency mismatches when producer or input path changes", async (t) => {
  const { worktree, store } = isolatedRepoFixture(t);
  writeFileSync(join(worktree, "a.txt"), "a");
  writeFileSync(join(worktree, "b.txt"), "b");

  await store.putFiles({ producer: "prod-a", idempotencyKey: "diff-put" }, ["a.txt"]);
  await assert.rejects(
    store.putFiles({ producer: "prod-b", idempotencyKey: "diff-put" }, ["a.txt"]),
    code("EVIDENCE_IDEMPOTENCY_MISMATCH"),
  );
  await assert.rejects(
    store.putFiles({ producer: "prod-a", idempotencyKey: "diff-put" }, ["b.txt"]),
    code("EVIDENCE_IDEMPOTENCY_MISMATCH"),
  );

  await store.withDurableRun({ producer: "prod-a", idempotencyKey: "diff-dur" }, async () => 1);
  await assert.rejects(
    store.withDurableRun({ producer: "prod-b", idempotencyKey: "diff-dur" }, async () => 1),
    code("EVIDENCE_IDEMPOTENCY_MISMATCH"),
  );
});

void test("pre-change receipt whose fingerprint included actor mismatches once and a new key succeeds", async (t) => {
  const { worktree, store, base, git } = isolatedRepoFixture(t);
  writeFileSync(join(worktree, "artifact.txt"), "hello");
  const actor = { agentRunId: "same-actor", sessionId: "same-session" };
  const first = await store.putFiles({ producer: "proof", actor, idempotencyKey: "legacy-key" }, [
    "artifact.txt",
  ]);
  // Rewrite the receipt with the pre-change fingerprint (which included actor).
  const legacyFingerprint = fingerprint(
    JSON.stringify([
      "put",
      store.repo,
      {
        actor: {
          agentRunId: actor.agentRunId,
          harness: undefined,
          role: undefined,
          sessionId: actor.sessionId,
        },
        source: {
          branch: "main",
          headSha: git("rev-parse", "HEAD"),
          initialChangeRequest: null,
          worktree,
        },
      },
      "proof",
      null,
      134217728,
      false,
      {},
      false,
      null,
      worktree,
      ["artifact.txt"],
    ]),
  );
  const receiptPath = join(base, "idempotency", fingerprint("legacy-key") + ".json");
  const receipt = JSON.parse(readFileSync(receiptPath, "utf8")) as Record<string, unknown>;
  writeFileSync(receiptPath, JSON.stringify({ ...receipt, fingerprint: legacyFingerprint }));

  await assert.rejects(
    store.putFiles({ producer: "proof", actor, idempotencyKey: "legacy-key" }, ["artifact.txt"]),
    code("EVIDENCE_IDEMPOTENCY_MISMATCH"),
  );
  const replacement = await store.putFiles(
    { producer: "proof", actor, idempotencyKey: "legacy-key-v2" },
    ["artifact.txt"],
  );
  assert.notEqual(replacement.runId, first.runId);
});
