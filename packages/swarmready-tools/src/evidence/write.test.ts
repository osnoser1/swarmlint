import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  statfsSync,
  symlinkSync,
  unlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";

import { fingerprint, ToolError, withMaintenanceLock } from "../shared/index.ts";
import { isolateEvidenceConfig } from "../test/evidence-env.ts";
import { fold, snapshot, addUsage } from "./accounting.ts";
import {
  createEvidenceStore,
  type RepoEvidenceStore,
  type SensitivityPolicy,
  type StoreConfig,
} from "./index.ts";
import type { Hooks } from "./ingest.ts";
import { explicitKey, remoteKey } from "./layout.ts";
import { makeStore } from "./store.ts";

isolateEvidenceConfig();
const KEY = "example/project";
const options = { producer: "test-run", actor: { agentRunId: "worker" } };
const policy: SensitivityPolicy = {
  inspectPath() {},
  inspector() {
    return { update() {}, finish() {} };
  },
};
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "evidence-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = { root, policy, quotas: { diskHeadroomBytes: 0 } };
  const base = join(root, "v2/github.com", KEY);
  const sha = fingerprint("data");
  return { root, config, base, blob: join(base, "blobs", "sha256", sha.slice(0, 2), sha) };
}
function open(config: StoreConfig, hooks?: Hooks): RepoEvidenceStore {
  return makeStore(config, hooks).openRepo(KEY);
}
function write(store: RepoEvidenceStore, content: string | Buffer = "data") {
  return store.withDurableRun(options, async ({ dir }) => {
    mkdirSync(join(dir, "nested"));
    writeFileSync(join(dir, "nested", "file"), content);
  });
}
function mode(path: string) {
  return statSync(path).mode & 0o777;
}
function events(base: string, name: string) {
  const dir = join(base, "diagnostics");
  if (!existsSync(dir)) return 0;
  let sum = 0;
  for (const file of readdirSync(dir)) {
    const fragment = JSON.parse(readFileSync(join(dir, file), "utf8")) as {
      name: string;
      value: number;
    };
    if (fragment.name === name) sum += fragment.value;
  }
  return sum;
}
function listed(path: string) {
  return existsSync(path) ? readdirSync(path) : [];
}
function code(expected: string) {
  return (error: unknown) =>
    error instanceof ToolError && error.code === expected && error.nextAction.length > 0;
}
void test("seal each inode before either link", async (t) => {
  const { config, blob } = fixture(t);
  let links = 0;
  const store = open(config, {
    link(from, to) {
      assert.equal(mode(String(from)), 0o400);
      links++;
      linkSync(from, to);
    },
  });
  const run = await write(store);
  assert.equal(links, 2);
  assert.equal(mode(blob), 0o400);
  assert.equal(mode(join(run.directory, "manifest.json")), 0o400);
  assert.equal(statSync(join(run.directory, "files/nested/file")).ino, statSync(blob).ino);
});

void test("private directories permit unlink of read-only files", async (t) => {
  const { config, blob } = fixture(t);
  const { directory } = await write(open(config));
  for (const path of ["", "files", "files/nested"])
    assert.equal(mode(join(directory, path)), 0o700);
  rmSync(directory, { recursive: true });
  assert.equal(statSync(blob).nlink, 1);
});

void test("preflight refuses every split device before staging", async (t) => {
  const { config } = fixture(t);
  for (const name of ["incoming", "runs", "blobs", "trash", "quarantine"]) {
    await assert.rejects(
      write(open(config, { device: (path) => (path.endsWith("/" + name) ? 1 : 2) })),
      code("EVIDENCE_DEVICE_MISMATCH"),
    );
  }
});

for (const errno of ["EMLINK", "EPERM", "ENOTSUP"]) {
  void test(errno + " falls back and skips empty blobs", async (t) => {
    const { config, base, blob } = fixture(t);
    const store = open(config, {
      link(from, to) {
        if (String(from) === blob) throw Object.assign(new Error(errno), { code: errno });
        linkSync(from, to);
      },
    });
    const empty = await write(store, "");
    assert.equal(empty.manifest.files[0]?.sha256, fingerprint(""));
    assert.deepEqual(readdirSync(join(base, "blobs")), []);
    const run = await write(store);
    assert.equal(run.manifest.dedupMode, errno === "EMLINK" ? "hardlink" : "copy-fallback");
    assert.equal(events(base, "agent_evidence_emlink_fallback_total"), Number(errno === "EMLINK"));
    const file = join(run.directory, "files/nested/file");
    assert.equal(mode(file), 0o400);
    assert.equal(readFileSync(file, "utf8"), "data");
    assert.equal(statSync(file).ino === statSync(blob).ino, errno === "EMLINK");
  });
}

void test("committed link exists before staging releases its link", async (t) => {
  const { config, blob } = fixture(t);
  const counts: number[] = [];
  await write(
    open(config, {
      checkpoint(step) {
        if (step === "blob" || step === "linked") counts.push(statSync(blob).nlink);
      },
    }),
  );
  assert.deepEqual(counts, [2, 3]);
  assert.equal(statSync(blob).nlink, 2);
});

void test("repair bad size, mode and digest under the repo lock, preserving old links", async (t) => {
  const { config, base, blob } = fixture(t);
  let checked = 0;
  const store = open(config, {
    async checkpoint(step) {
      if (step !== "repair") return;
      await assert.rejects(
        withMaintenanceLock(join(base, "store.lock.sqlite"), () => undefined, { waitMs: 0 }),
        { code: "LOCK_BUSY" },
      );
      checked++;
    },
  });
  for (const content of ["bad", "evil", "data"]) {
    const run = await write(store);
    chmodSync(blob, 0o600);
    writeFileSync(blob, content);
    if (content !== "data") chmodSync(blob, 0o400);
    await write(store);
    assert.equal(readFileSync(blob, "utf8"), "data");
    assert.equal(mode(blob), 0o400);
    assert.notEqual(statSync(blob).ino, statSync(join(run.directory, "files/nested/file")).ino);
  }
  assert.equal(checked, 3);
  assert.equal(events(base, "agent_evidence_invalid_blob_repairs_total"), 3);
});

void test("blobs above 1 MiB reuse on size and mode unless verifyOnReuse is set", async (t) => {
  const { config, base } = fixture(t);
  const large = Buffer.alloc(1048577, 1);
  const sha = fingerprint(large);
  const blob = join(base, "blobs/sha256", sha.slice(0, 2), sha);
  await write(open(config), large);
  chmodSync(blob, 0o600);
  writeFileSync(blob, Buffer.alloc(large.length, 2));
  chmodSync(blob, 0o400);
  await write(open(config), large);
  assert.equal(events(base, "agent_evidence_invalid_blob_repairs_total"), 0);
  const run = await write(open({ ...config, verifyOnReuse: true }), large);
  assert.equal(events(base, "agent_evidence_invalid_blob_repairs_total"), 1);
  assert.deepEqual(readFileSync(join(run.directory, "files/nested/file")), large);
});

void test("receipt replays result, indexes and pin once, and refuses a pruned run", async (t) => {
  const { config, base } = fixture(t);
  const store = createEvidenceStore(config).openRepo(KEY);
  const opts = {
    ...options,
    pr: 12,
    pin: { ref: "case", reason: "proof", days: null },
    idempotencyKey: "key",
  };
  let calls = 0;
  const retry = () =>
    store.withDurableRun(opts, async ({ addExtension }) => {
      addExtension("unit", "seconds");
      return ++calls;
    });
  const first = await retry();
  assert.deepEqual(
    first.warnings.map((w) => w.code),
    ["EVIDENCE_PIN_NO_EXPIRY"],
  );
  const again = await retry();
  assert.deepEqual({ ...again, warnings: [] }, { ...first, warnings: [] });
  assert.equal(calls, 1);
  assert.equal(first.manifest.extensions.unit, "seconds");
  const [pin] = readdirSync(join(base, "pins"));
  assert.deepEqual(JSON.parse(readFileSync(join(base, "pins", pin ?? ""), "utf8")) as unknown, {
    version: 1,
    pinId: pin?.slice(0, -5),
    runIds: [first.runId],
    ref: "case",
    reason: "proof",
    createdBy: "worker",
    createdAt: first.manifest.createdAt,
    expiresAt: null,
  });
  const summary = {
    version: 1,
    runId: first.runId,
    producer: options.producer,
    agentRunId: "worker",
    createdAt: first.manifest.createdAt,
    logicalBytes: 0,
    fileCount: 0,
  };
  const stage = {
    stage: (
      JSON.parse(readFileSync(join(base, "status-deltas", first.runId + ".json"), "utf8")) as {
        stage: string;
      }
    ).stage,
  };
  for (const [kind, key, extra] of [
    ["producer", options.producer, {}],
    ["agent", fingerprint("worker"), {}],
    ["change-request", "pr-12", { linkedAt: first.manifest.createdAt }],
    ["by-day", first.manifest.createdAt.slice(0, 10), stage],
  ] as const) {
    const pointer = join(base, "links", kind, key, first.runId + ".json");
    assert.equal(mode(pointer), 0o600);
    assert.deepEqual(JSON.parse(readFileSync(pointer, "utf8")), { ...summary, ...extra });
  }
  await assert.rejects(
    store.withDurableRun({ ...opts, pr: 13 }, async () => 0),
    code("EVIDENCE_IDEMPOTENCY_MISMATCH"),
  );
  rmSync(first.directory, { recursive: true });
  await assert.rejects(retry(), code("EVIDENCE_RUN_NOT_FOUND"));
});

void test("a retry completes indexing and the pin after a failure following publication", async (t) => {
  const { config, base } = fixture(t);
  let fail = true;
  const store = open(config, {
    checkpoint(step) {
      if (step === "published" && fail) {
        fail = false;
        throw new Error("index interrupted");
      }
    },
  });
  const opts = { ...options, pin: { ref: "case", reason: "proof" }, idempotencyKey: "b1" };
  let calls = 0;
  await assert.rejects(
    store.withDurableRun(opts, async () => ++calls),
    /index interrupted/u,
  );
  const [published] = readdirSync(join(base, "runs"));
  assert.equal(existsSync(join(base, "pins")), false);
  const run = await store.withDurableRun(opts, async () => ++calls);
  assert.equal(calls, 1);
  assert.equal(run.runId, published);
  const [pin] = readdirSync(join(base, "pins"));
  const record = JSON.parse(readFileSync(join(base, "pins", pin ?? ""), "utf8")) as {
    runIds: string[];
  };
  assert.deepEqual(record.runIds, [run.runId]);
  assert.ok(existsSync(join(base, "links/producer", options.producer, run.runId + ".json")));
  assert.deepEqual(readdirSync(join(base, "incoming")), []);
  const receipt = JSON.parse(
    readFileSync(join(base, "idempotency", fingerprint("b1") + ".json"), "utf8"),
  ) as { state: string; data: { runId: string; unfinished?: unknown } };
  assert.deepEqual([receipt.state, receipt.data.runId], ["completed", run.runId]);
  // A second replay finds the stage gone and skips the completed indexing.
  assert.equal((await store.withDurableRun(opts, async () => ++calls)).runId, run.runId);
  assert.equal(readdirSync(join(base, "pins")).length, 1);
});

void test("a dead writer's pending receipt is recovered, or kept with EVIDENCE_RECOVERY_REQUIRED", async (t) => {
  const { config, base } = fixture(t);
  const path = join(base, "idempotency", fingerprint("dead") + ".json");
  let pending = "";
  let fail = true;
  const store = open(config, {
    checkpoint(step) {
      if (step === "published" && fail) {
        fail = false;
        pending = readFileSync(path, "utf8");
        throw new Error("writer exited");
      }
    },
  });
  const opts = { ...options, pin: { ref: "case", reason: "proof" }, idempotencyKey: "dead" };
  let calls = 0;
  await assert.rejects(
    store.withDurableRun(opts, async () => ++calls),
    /writer exited/u,
  );
  // Restore the receipt as the writer left it, owned by a process that exited.
  const owner = { pid: process.pid, processToken: "exited", startedAt: new Date(0).toISOString() };
  writeFileSync(path, JSON.stringify({ ...(JSON.parse(pending) as object), owner }));
  const [published = ""] = readdirSync(join(base, "runs"));
  const manifest = join(base, "runs", published, "manifest.json");
  const text = readFileSync(manifest, "utf8");
  chmodSync(manifest, 0o600);
  writeFileSync(manifest, "{");
  await assert.rejects(
    store.withDurableRun(opts, async () => ++calls),
    code("EVIDENCE_RECOVERY_REQUIRED"),
  );
  assert.equal((JSON.parse(readFileSync(path, "utf8")) as { state: string }).state, "pending");
  writeFileSync(manifest, text);
  const run = await store.withDurableRun(opts, async () => ++calls);
  assert.deepEqual([calls, run.runId, run.result], [1, published, 1]);
  assert.equal(readdirSync(join(base, "pins")).length, 1);
  assert.deepEqual(readdirSync(join(base, "incoming")), []);
});

void test("a key recovered by another process stops the write with EVIDENCE_IN_PROGRESS", async (t) => {
  for (const step of ["day", "indexed"] as const) {
    const { config, base } = fixture(t);
    const key = "lost-" + step;
    const path = join(base, "idempotency", fingerprint(key) + ".json");
    const taken = randomUUID();
    const store = open(config, {
      checkpoint(at) {
        // Another process recovered the key and holds a new reservation.
        if (at === step)
          writeFileSync(
            path,
            JSON.stringify({
              ...(JSON.parse(readFileSync(path, "utf8")) as object),
              reservation: taken,
            }),
          );
      },
    });
    const opts = { ...options, pin: { ref: "case", reason: "proof" }, idempotencyKey: key };
    let lost: (ToolError & { runId?: string }) | undefined;
    await assert.rejects(
      store.withDurableRun(opts, async () => 1),
      (error: ToolError) => {
        lost = error;
        return error.code === "EVIDENCE_IN_PROGRESS";
      },
    );
    assert.match(lost?.nextAction ?? "", /same idempotency key/u);
    // The handle never rewrote or removed the other reservation.
    const receipt = JSON.parse(readFileSync(path, "utf8")) as {
      state: string;
      reservation: string;
    };
    assert.deepEqual([receipt.state, receipt.reservation], ["pending", taken]);
    const runs = readdirSync(join(base, "runs"));
    if (step === "day") {
      // Nothing published: no run, pin, delta, day pointer or stage remains.
      assert.deepEqual([runs, lost?.runId], [[], undefined]);
      assert.equal(existsSync(join(base, "pins")), false);
      assert.deepEqual(readdirSync(join(base, "status-deltas")), []);
      assert.deepEqual(
        readdirSync(join(base, "links", "by-day")).flatMap((d) =>
          readdirSync(join(base, "links", "by-day", d)),
        ),
        [],
      );
      assert.deepEqual(readdirSync(join(base, "incoming")), []);
    } else {
      assert.deepEqual(runs, [lost?.runId]);
      assert.equal(readdirSync(join(base, "pins")).length, 1);
    }
  }
});

void test("guard sees each chunk before blob publication and requires explicit single-file approval", async (t) => {
  const { config, base, root } = fixture(t);
  let chunks = 0;
  const seen: string[] = [];
  const restricted = new ToolError("RESTRICTED", "Restricted file.", "Submit redacted text.");
  const store = createEvidenceStore({
    ...config,
    policy: {
      inspectPath(path) {
        seen.push(path);
      },
      inspector() {
        return {
          update() {
            chunks++;
          },
          finish() {
            throw restricted;
          },
        };
      },
    },
  }).openRepo(KEY);
  const input = join(root, "input");
  writeFileSync(input, Buffer.alloc(65537));
  await assert.rejects(store.putFiles({ ...options, base: root }, [input]), restricted);
  assert.equal(chunks, 2);
  assert.deepEqual(seen, ["input"]);
  for (const name of ["incoming", "runs", "blobs"])
    assert.deepEqual(readdirSync(join(base, name)), []);
  const approved = { ...options, base: root, approveSensitive: true, approvalReason: "manual" };
  await assert.rejects(store.putFiles(approved, [input, input]), code("EVIDENCE_USAGE"));
  await assert.rejects(store.putFiles(options, [input]), code("EVIDENCE_INVALID_INPUT"));
  const { manifest } = await store.putFiles(approved, [input]);
  assert.equal(manifest.sensitivityOverride.reason, "manual");
  assert.equal(manifest.files[0]?.sourcePath, input);
  assert.equal(mode(input), 0o666 & ~process.umask());
});

void test("the core path guard sees put source directories that the stored path omits", async (t) => {
  const { config, base, root } = fixture(t);
  const store = createEvidenceStore(config).openRepo(KEY);
  const secrets = join(root, "src", ".secrets");
  mkdirSync(secrets, { recursive: true });
  const token = join(secrets, "api-token");
  writeFileSync(token, "value");
  const refusal = {
    code: "EVIDENCE_RESTRICTED",
    name: "RestrictedEvidenceError",
    ruleId: "path.secrets",
    nextAction: "Drop the file from the submission or keep it ephemeral in the worktree.",
  };
  await assert.rejects(store.putFiles({ ...options, base: secrets }, ["api-token"]), {
    ...refusal,
    file: "api-token",
    sourcePath: realpathSync(token),
  });
  await assert.rejects(
    store.putFiles({ ...options, base: dirname(secrets) }, [".secrets"]),
    refusal,
  );
  await assert.rejects(
    store.withDurableRun(options, async ({ dir }) => {
      mkdirSync(join(dir, ".secrets"));
      writeFileSync(join(dir, ".secrets", "key"), "value");
    }),
    refusal,
  );
  for (const name of ["incoming", "runs", "blobs"])
    assert.deepEqual(readdirSync(join(base, name)), []);
});

void test("consumer path rules match the stored key relative to the put base", async (t) => {
  const { root, config } = fixture(t);
  const input = join(root, "private");
  mkdirSync(join(input, "private"), { recursive: true });
  writeFileSync(join(input, "ok.txt"), "clean");
  writeFileSync(join(input, "private", "blocked.txt"), "clean");

  const seen: string[] = [];
  const consumer = createEvidenceStore({
    ...config,
    policy: {
      ...policy,
      inspectPath(path) {
        seen.push(path);
        if (!path.split("/").includes("private")) return undefined;
        return { ok: false, version: 1, file: path, ruleId: "consumer.path", alternative: "" };
      },
    },
  }).openRepo(KEY);
  const put = { ...options, base: input };
  const run = await consumer.putFiles(put, ["ok.txt"]);
  assert.equal(run.manifest.files[0]?.path, "ok.txt");
  await assert.rejects(consumer.putFiles(put, ["private/blocked.txt"]), {
    name: "RestrictedEvidenceError",
    code: "EVIDENCE_RESTRICTED",
    file: "private/blocked.txt",
    ruleId: "consumer.path",
    nextAction: "Submit a sanitized copy or omit the file.",
  });
  assert.deepEqual(seen, ["ok.txt", "private/blocked.txt"]);

  const sourcePolicy = createEvidenceStore({
    ...config,
    sensitivityPolicy: {
      ...policy,
      inspectSourcePath(source) {
        assert.equal(source, realpathSync(join(input, "ok.txt")));
        return { ok: false, version: 1, file: source, ruleId: "consumer.source", alternative: "" };
      },
    },
  }).openRepo(KEY);
  await assert.rejects(sourcePolicy.putFiles(put, ["ok.txt"]), {
    code: "EVIDENCE_RESTRICTED",
    file: "ok.txt",
    ruleId: "consumer.source",
  });
});

void test("a parent directory swapped for a symlink cannot redirect reads, chmod or unlink", async (t) => {
  const { config, base, root } = fixture(t);
  const outside = join(root, "outside");
  mkdirSync(outside);
  const victim = join(outside, "f2");
  writeFileSync(victim, "x".repeat(27));
  chmodSync(victim, 0o644);
  let dir = "";
  let inspected = 0;
  const store = open(config, {
    checkpoint(step) {
      // Swap after f1 is installed, before f2 is opened.
      if (step !== "inspect" || ++inspected !== 3) return;
      assert.equal(existsSync(join(dir, "sub")), false);
      const stage = dirname(dir);
      const walk = join(stage, readdirSync(stage).find((name) => name.startsWith("walk-")) ?? "");
      renameSync(join(walk, "sub"), join(stage, "moved"));
      symlinkSync(outside, join(walk, "sub"));
    },
  });
  await assert.rejects(
    store.withDurableRun(options, async (session) => {
      dir = session.dir;
      mkdirSync(join(dir, "sub"));
      writeFileSync(join(dir, "sub", "f1"), "one");
      writeFileSync(join(dir, "sub", "f2"), "two");
    }),
    code("EVIDENCE_INVALID_INPUT"),
  );
  assert.equal(readFileSync(victim, "utf8"), "x".repeat(27));
  assert.equal(mode(victim), 0o644);
  assert.deepEqual(readdirSync(join(base, "runs")), []);
  assert.deepEqual(readdirSync(join(base, "incoming")), []);
});

void test("read-only producer directories publish, and cleanup keeps the producer error", async (t) => {
  const { config, base } = fixture(t);
  const store = open(config);
  const tree = (dir: string) => {
    mkdirSync(join(dir, "ro"));
    writeFileSync(join(dir, "ro", "report.txt"), "report");
    chmodSync(join(dir, "ro", "report.txt"), 0o444);
    chmodSync(join(dir, "ro"), 0o555);
  };
  const run = await store.withDurableRun(options, async ({ dir }) => tree(dir));
  assert.equal(readFileSync(join(run.directory, "files/ro/report.txt"), "utf8"), "report");
  assert.equal(mode(join(run.directory, "files/ro")), 0o700);
  await assert.rejects(
    store.withDurableRun(options, async ({ dir }) => {
      tree(dir);
      throw new Error("producer failed");
    }),
    /producer failed/u,
  );
  assert.deepEqual(readdirSync(join(base, "incoming")), []);
});

void test("refuse unsafe roots, keys, links, policies and limits with recovery actions", async (t) => {
  const { config, root } = fixture(t);
  assert.throws(() => makeStore({ root }), code("EVIDENCE_CONFIG"));
  const checkout = join(root, "checkout");
  mkdirSync(join(checkout, ".git"), { recursive: true });
  const inside = join(checkout, "inside");
  assert.throws(() => makeStore({ ...config, root: inside }), code("EVIDENCE_UNSAFE_ROOT"));
  assert.equal(existsSync(inside), false);
  assert.throws(() => makeStore(config).openRepo("../escape"), code("EVIDENCE_USAGE"));
  const store = open(config);
  for (const [invalid, expected] of [
    [{ repo: "other/project" }, "EVIDENCE_USAGE"],
    [{ producer: "../bad" }, "EVIDENCE_USAGE"],
    [{ maxBytes: 1073741825 }, "EVIDENCE_USAGE"],
    [{ pr: 0 }, "EVIDENCE_USAGE"],
    [{ changeRequest: "pr-abc" }, "EVIDENCE_USAGE"],
    [{ pin: { ref: "case", reason: "proof", days: 2000001 } }, "EVIDENCE_USAGE"],
  ] as const) {
    await assert.rejects(
      store.withDurableRun({ ...options, ...invalid }, async () => 0),
      code(expected),
    );
  }
  await assert.rejects(
    store.withDurableRun({ ...options, maxBytes: 1 }, async ({ dir }) =>
      writeFileSync(join(dir, "a"), "ab"),
    ),
    code("EVIDENCE_RUN_TOO_LARGE"),
  );
  await assert.rejects(
    store.withDurableRun(options, async ({ dir }) => symlinkSync(root, join(dir, "outside"))),
    code("EVIDENCE_INVALID_INPUT"),
  );
  await assert.rejects(
    write(open({ ...config, quotas: { diskHeadroomBytes: Number.MAX_SAFE_INTEGER } })),
    code("EVIDENCE_DISK_HEADROOM"),
  );
  const aborted = AbortSignal.abort();
  await assert.rejects(
    store.withDurableRun({ ...options, signal: aborted }, async () => 0),
    code("EVIDENCE_CANCELLED"),
  );
});

void test("repo keys expand shorthand only when explicit and keep long remote paths", () => {
  assert.equal(explicitKey("Owner/Repo"), "github.com/owner/repo");
  assert.equal(explicitKey("owner/repo", "Git.Example.org"), "git.example.org/owner/repo");
  assert.equal(explicitKey("gitlab.com/Group/Sub/Repo"), "gitlab.com/group/sub/repo");
  assert.equal(explicitKey("local-0123456789ab"), "local-0123456789ab");
  for (const invalid of ["../escape", "a/../b", "host/a//b", "local-xyz/a/b", "repo"])
    assert.throws(() => explicitKey(invalid), code("EVIDENCE_USAGE"));
  assert.equal(
    remoteKey("https://Git.Example.com:8443/Group/Sub/Repo.git/?x=1#y"),
    "git.example.com/group/sub/repo",
  );
  assert.equal(remoteKey("ssh://EXAMPLE.org/owner/repo.git"), "example.org/owner/repo");
  assert.equal(remoteKey("example.org:owner/repo.git"), "example.org/owner/repo");
  assert.equal(
    remoteKey("https://dev.example.com/org/project/_git/repo"),
    "dev.example.com/org/project/_git/repo",
  );
  assert.throws(() => remoteKey("https://git.example.com/"), code("EVIDENCE_USAGE"));
  assert.equal(remoteKey("/srv/repo.git"), undefined);
  assert.equal(remoteKey("file:///srv/repo.git"), undefined);
});

void test("an explicit key leaves source empty and change requests canonical", async (t) => {
  const { config } = fixture(t);
  const store = open(config);
  for (const [changeRequest, expected] of [
    ["PR-012", "pr-12"],
    ["mr-0", "mr-0"],
    ["Jira-ABC.1", "jira-abc.1"],
  ] as const) {
    const run = await store.withDurableRun({ ...options, changeRequest }, async () => 0);
    assert.deepEqual(run.manifest.source, {
      worktree: null,
      branch: null,
      headSha: null,
      initialChangeRequest: expected,
    });
  }
});

void test("repo markers are written once and nested keys are refused", async (t) => {
  const { config, base, root } = fixture(t);
  await write(open(config));
  const marker = statSync(join(base, ".repo.json"));
  await write(open(config));
  assert.equal(statSync(join(base, ".repo.json")).mtimeMs, marker.mtimeMs);
  assert.deepEqual(
    readdirSync(base).filter((name) => name.endsWith(".tmp")),
    [],
  );
  await assert.rejects(
    write(makeStore(config).openRepo("github.com/example/project/sub")),
    code("EVIDENCE_UNSAFE_ROOT"),
  );
  await write(makeStore(config).openRepo("example.org/a/b/c"));
  await assert.rejects(
    write(makeStore(config).openRepo("example.org/a/b")),
    code("EVIDENCE_UNSAFE_ROOT"),
  );
  assert.ok(existsSync(join(root, "v2/example.org/a/b/c/.repo.json")));
});

void test("a ctime change from another link does not refuse an unchanged staged file", async (t) => {
  const { config, blob } = fixture(t);
  const store = open(config, {
    checkpoint(step) {
      if (step !== "linked") return;
      linkSync(blob, blob + ".other");
      unlinkSync(blob + ".other");
    },
  });
  const run = await write(store);
  assert.equal(readFileSync(join(run.directory, "files/nested/file"), "utf8"), "data");
});

void test("producer failures always surface, with optional diagnostic publication", async (t) => {
  const { base, config } = fixture(t);
  for (const commitOnError of [false, true]) {
    await assert.rejects(
      open(config).withDurableRun({ ...options, commitOnError }, async ({ dir }) => {
        writeFileSync(join(dir, "proof"), "failed");
        throw new Error("producer failed");
      }),
      (error: Error & { runId?: string }) =>
        error.message === "producer failed" && (error.runId !== undefined) === commitOnError,
    );
    assert.equal(readdirSync(join(base, "runs")).length, Number(commitOnError));
    assert.deepEqual(readdirSync(join(base, "incoming")), []);
  }
});

void test("a pending receipt excludes a live retry and releases on failure", async (t) => {
  const { config } = fixture(t);
  const store = open(config);
  const opts = { ...options, idempotencyKey: "retry" };
  await assert.rejects(
    store.withDurableRun(opts, async () => {
      await assert.rejects(
        store.withDurableRun(opts, async () => 0),
        code("EVIDENCE_IN_PROGRESS"),
      );
      throw new Error("failed");
    }),
    /failed/u,
  );
  assert.equal((await store.withDurableRun(opts, async () => 1)).result, 1);
});

void test("a blob removed before linking is reinstalled from staging", async (t) => {
  const { config, blob } = fixture(t);
  let first = true;
  const store = open(config, {
    checkpoint(step) {
      if (step === "blob" && first) {
        first = false;
        rmSync(blob);
      }
    },
  });
  await write(store);
  assert.equal(statSync(blob).nlink, 2);
});

void test("put preserves a base-relative tree and refuses overlapping inputs", async (t) => {
  const { config, root } = fixture(t);
  const base = join(root, "input");
  mkdirSync(join(base, "logs"), { recursive: true });
  writeFileSync(join(base, "logs", "one"), "a");
  writeFileSync(join(base, "top"), "b");
  const store = open(config);
  const run = await store.putFiles({ ...options, base }, ["logs"]);
  assert.equal(run.manifest.files[0]?.path, "logs/one");
  await assert.rejects(
    store.putFiles({ ...options, base }, ["logs", "logs/one"]),
    code("EVIDENCE_INVALID_INPUT"),
  );
  await assert.rejects(
    store.putFiles({ ...options, base: join(base, "logs") }, ["../top"]),
    code("EVIDENCE_INVALID_INPUT"),
  );
});

void test("a late mutation in a staged file aborts publication", async (t) => {
  const { base, config } = fixture(t);
  let file = "";
  const store = open(config, {
    checkpoint(step) {
      if (step === "linked") {
        const stage = dirname(dirname(file));
        const walk = readdirSync(stage).find((name) => name.startsWith("walk-")) ?? "";
        chmodSync(join(stage, walk, "changing"), 0o600);
        writeFileSync(join(stage, walk, "changing"), "changed");
      }
    },
  });
  await assert.rejects(
    store.withDurableRun(options, async ({ dir }) => {
      file = join(dir, "changing");
      writeFileSync(file, "stable");
    }),
    code("EVIDENCE_INVALID_INPUT"),
  );
  assert.deepEqual(readdirSync(join(base, "runs")), []);
});

void test("the delta and day pointer precede publication and the writer leaves status alone", async (t) => {
  const { base, config } = fixture(t);
  let checked = false;
  const store = open(config, {
    checkpoint(step) {
      if (step === "day") {
        assert.deepEqual(readdirSync(join(base, "runs")), []);
        const [delta] = readdirSync(join(base, "status-deltas"));
        const days = join(base, "links/by-day");
        const [pointer] = readdirSync(join(days, readdirSync(days).join("")));
        assert.equal(pointer, delta);
        const { stage } = JSON.parse(
          readFileSync(join(days, readdirSync(days).join(""), pointer ?? ""), "utf8"),
        ) as { stage: string };
        assert.deepEqual(readdirSync(join(base, "incoming")), [stage]);
        checked = true;
      }
    },
  });
  await write(store);
  assert.equal(checked, true);
  assert.equal(existsSync(join(base, "status.json")), false);
});

void test("a fold counts live runs and discards deltas whose runs cannot return", async (t) => {
  const { base, config } = fixture(t);
  const store = open(config);
  const ghost = "20000101T000000Z-00000000-0000-7000-8000-000000000000-00000000";
  await write(store);
  mkdirSync(join(base, "status-deltas"), { recursive: true });
  writeFileSync(
    join(base, "status-deltas", ghost + ".json"),
    JSON.stringify({
      version: 1,
      runId: ghost,
      stage: "stage-00000000-0000-4000-8000-000000000000",
      producer: "ghost",
      logicalBytes: 99,
    }),
  );
  const runs = [await write(store), await write(store)];
  assert.equal(existsSync(join(base, "status.json")), false);
  fold(base, "github.com/" + KEY, 256);
  const status = JSON.parse(readFileSync(join(base, "status.json"), "utf8")) as {
    runs: number;
    logicalBytes: number;
    asOf: string;
    folded: string[];
    byProducer: unknown;
  };
  assert.equal(status.runs, 3);
  assert.equal(status.logicalBytes, 12);
  assert.equal(status.asOf, runs[1]?.runId);
  assert.equal(status.folded.length, 4);
  assert.deepEqual(status.byProducer, { "test-run": { runs: 3, logicalBytes: 12 } });
  assert.deepEqual(readdirSync(join(base, "status-deltas")), []);
});

void test("a busy repo lock turns a fold into one rate-limited prune request", async (t) => {
  const { base, config } = fixture(t);
  const store = open({ ...config, pendingMarkerThreshold: 1 });
  await write(store);
  await withMaintenanceLock(join(base, "store.lock.sqlite"), async () => {
    assert.deepEqual((await write(store)).warnings, []);
    await write(store);
  });
  assert.deepEqual(readdirSync(join(base, "prune-requests")), ["000000000001.json"]);
  assert.equal(readdirSync(join(base, "status-deltas")).length, 3);
});

void test("a returned policy refusal stops reuse of already stored bytes", async (t) => {
  const { config, base } = fixture(t);
  await write(open(config));
  const restricted = open({
    ...config,
    policy: {
      ...policy,
      inspector(path) {
        return {
          update() {},
          finish() {
            return {
              ok: false,
              version: 1,
              file: path,
              ruleId: "restricted",
              alternative: "Submit redacted text.",
            };
          },
        };
      },
    },
  });
  await assert.rejects(write(restricted), {
    code: "EVIDENCE_RESTRICTED",
    file: "nested/file",
    ruleId: "restricted",
    nextAction: "Submit redacted text.",
  });
  assert.equal(readdirSync(join(base, "runs")).length, 1);
});

// The guard's exported decision types (#408), copied so a consumer change that
// rejects them fails typecheck here. Import createCoreSensitivityPolicy instead
// once the guard is in this branch's base.
interface GuardRefusal {
  readonly ok: false;
  readonly version: 1;
  readonly file: string;
  readonly ruleId: string;
  readonly alternative: string;
}
type GuardResult = { readonly ok: true } | GuardRefusal;
interface GuardPolicy {
  inspectPath(relpath: string): GuardResult;
  inspector(relpath: string): {
    update(chunk: Uint8Array): GuardRefusal | void;
    finish(): GuardResult;
  };
}

void test("a guard-shaped policy is accepted and an early update refusal stops the write", async (t) => {
  const { config, base } = fixture(t);
  let finished = false;
  const guard: GuardPolicy = {
    inspectPath: () => ({ ok: true }),
    inspector: (file) => ({
      update: () => ({ ok: false, version: 1, file, ruleId: "token", alternative: "Redact it." }),
      finish: () => {
        finished = true;
        return { ok: true };
      },
    }),
  };
  const accepted: SensitivityPolicy = guard;
  await assert.rejects(write(open({ ...config, policy: accepted })), {
    code: "EVIDENCE_RESTRICTED",
    file: "nested/file",
    ruleId: "token",
    nextAction: "Redact it.",
  });
  assert.equal(finished, false);
  assert.equal(existsSync(join(base, "runs")) ? readdirSync(join(base, "runs")).length : 0, 0);
});

// Review r2 reproductions.

void test("a keyed commitOnError failure publishes once and replays its failure", async (t) => {
  const { config, base } = fixture(t);
  const store = open(config);
  const opts = { ...options, commitOnError: true, idempotencyKey: "failed" };
  let calls = 0;
  const fail = () =>
    store.withDurableRun(opts, async ({ dir }) => {
      calls++;
      writeFileSync(join(dir, "trace"), "log");
      throw new Error("producer failed");
    });
  let first: (Error & { runId?: string }) | undefined;
  await assert.rejects(fail(), (error: Error & { runId?: string }) => {
    first = error;
    return error.message === "producer failed" && error.runId !== undefined;
  });
  await assert.rejects(
    fail(),
    (error: ToolError & { runId?: string }) =>
      error.code === "EVIDENCE_PRODUCER_FAILED" &&
      error.runId === first?.runId &&
      error.message.includes("producer failed"),
  );
  assert.equal(calls, 1);
  assert.deepEqual(readdirSync(join(base, "runs")), [first?.runId]);
  const receipt = JSON.parse(
    readFileSync(join(base, "idempotency", fingerprint("failed") + ".json"), "utf8"),
  ) as { state: string };
  assert.equal(receipt.state, "completed");
});

void test("a fold counts a run that publishes between its manifest and stage checks", async (t) => {
  const { config, base } = fixture(t);
  const run = await write(open(config));
  const { stage } = JSON.parse(
    readFileSync(join(base, "status-deltas", run.runId + ".json"), "utf8"),
  ) as { stage: string };
  // Put the run back in its pre-publish state: staged, not yet renamed.
  const staged = join(base, "incoming", stage);
  mkdirSync(staged, { mode: 0o700 });
  renameSync(run.directory, join(staged, "committed"));
  fold(base, "github.com/" + KEY, 256, (runId) => {
    if (runId !== run.runId) return;
    renameSync(join(staged, "committed"), run.directory);
    rmSync(staged, { recursive: true });
  });
  const status = JSON.parse(readFileSync(join(base, "status.json"), "utf8")) as {
    runs: number;
    logicalBytes: number;
  };
  assert.deepEqual([status.runs, status.logicalBytes], [1, 4]);
  assert.deepEqual(readdirSync(join(base, "status-deltas")), []);
});

void test("a symlinked put base is inspected at its real path", async (t) => {
  const { config, base, root } = fixture(t);
  const store = createEvidenceStore(config).openRepo(KEY);
  const secrets = join(root, "src", ".secrets");
  mkdirSync(secrets, { recursive: true });
  writeFileSync(join(secrets, "api-token"), "value");
  const link = join(root, "src", "notes");
  symlinkSync(secrets, link);
  await assert.rejects(
    store.putFiles({ ...options, base: link }, ["api-token"]),
    code("EVIDENCE_RESTRICTED"),
  );
  for (const name of ["incoming", "runs", "blobs"]) assert.deepEqual(listed(join(base, name)), []);
});

void test("a put source directory swapped during the copy is refused", async (t) => {
  const { config, base, root } = fixture(t);
  const src = join(root, "src");
  mkdirSync(join(src, "logs"), { recursive: true });
  writeFileSync(join(src, "logs", "a"), "one");
  writeFileSync(join(src, "logs", "b"), "two");
  const outside = join(root, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "b"), "secret");
  let visits = 0;
  const store = open(config, {
    checkpoint(step) {
      // Swap the parent after a is copied, before b is opened.
      if (step !== "import" || ++visits !== 3) return;
      renameSync(join(src, "logs"), join(src, "moved"));
      symlinkSync(outside, join(src, "logs"));
    },
  });
  await assert.rejects(
    store.putFiles({ ...options, base: src }, ["logs"]),
    code("EVIDENCE_INVALID_INPUT"),
  );
  assert.equal(visits, 3);
  assert.deepEqual(listed(join(base, "runs")), []);
});

void test("recovery keeps the receipt while the deletion journal may restore the run", async (t) => {
  const { config, base } = fixture(t);
  const key = "journal";
  const path = join(base, "idempotency", fingerprint(key) + ".json");
  let pending = "";
  let fail = true;
  const store = open(config, {
    checkpoint(step) {
      if (step === "published" && fail) {
        fail = false;
        pending = readFileSync(path, "utf8");
        throw new Error("writer exited");
      }
    },
  });
  const opts = { ...options, idempotencyKey: key };
  let calls = 0;
  await assert.rejects(
    store.withDurableRun(opts, async () => ++calls),
    /writer exited/u,
  );
  const owner = { pid: process.pid, processToken: "exited", startedAt: new Date(0).toISOString() };
  writeFileSync(path, JSON.stringify({ ...(JSON.parse(pending) as object), owner }));
  const [id = ""] = readdirSync(join(base, "runs"));
  // Prune moved the run to trash and journaled it, so it may still restore it.
  const trash = join(base, "trash", "run-" + id);
  renameSync(join(base, "runs", id), trash);
  writeFileSync(
    join(base, "gc.pending.json"),
    JSON.stringify({
      version: 1,
      entries: [{ kind: "run", runId: id, source: join(base, "runs", id), trash, phase: "moved" }],
    }),
  );
  await assert.rejects(
    store.withDurableRun(opts, async () => ++calls),
    code("EVIDENCE_RECOVERY_REQUIRED"),
  );
  assert.equal(calls, 1);
  assert.equal((JSON.parse(readFileSync(path, "utf8")) as { state: string }).state, "pending");
  assert.deepEqual(readdirSync(join(base, "status-deltas")), [id + ".json"]);
  assert.equal(readdirSync(join(base, "incoming")).length, 1);
  // Prune restores the run and clears its journal entry; recovery then finishes it.
  renameSync(trash, join(base, "runs", id));
  rmSync(join(base, "gc.pending.json"));
  const run = await store.withDurableRun(opts, async () => ++calls);
  assert.deepEqual([calls, run.runId], [1, id]);
  assert.deepEqual(readdirSync(join(base, "incoming")), []);
});

void test("a keyed producer must return a JSON-safe result before publication", async (t) => {
  const { config, base } = fixture(t);
  const store = open(config);
  const unsafe: unknown[] = [
    Number.NaN,
    -0,
    Object.create(null),
    [undefined],
    new Date(0),
    { a: Infinity },
    1n,
  ];
  for (const [index, value] of unsafe.entries())
    await assert.rejects(
      store.withDurableRun({ ...options, idempotencyKey: "json-" + index }, async () => value),
      code("EVIDENCE_INVALID_INPUT"),
    );
  assert.deepEqual(listed(join(base, "runs")), []);
  const result = { list: [1, "two", null, true], nested: { n: -1.5 } };
  const opts = { ...options, idempotencyKey: "json-ok" };
  assert.deepEqual((await store.withDurableRun(opts, async () => result)).result, result);
  assert.deepEqual((await store.withDurableRun(opts, async () => ({}))).result, result);
});

void test("a two-segment key with a dotted first segment names its host", async (t) => {
  const { config } = fixture(t);
  assert.equal(explicitKey("Git.Example.com/Repo"), "git.example.com/repo");
  assert.equal(explicitKey("owner/repo", "git.example.org"), "git.example.org/owner/repo");
  assert.equal(remoteKey("https://git.example.com/repo.git"), "git.example.com/repo");
  assert.equal(remoteKey("git@gitserver:repo"), "gitserver/repo");
  assert.equal(makeStore(config).openRepo("git.example.com/repo").repo, "git.example.com/repo");
});

void test("a write folds at most pendingMarkerThreshold markers", async (t) => {
  const { config, base } = fixture(t);
  for (let i = 0; i < 5; i++) await write(open(config));
  await write(open({ ...config, pendingMarkerThreshold: 2 }));
  const status = JSON.parse(readFileSync(join(base, "status.json"), "utf8")) as {
    runs: number;
    folded: string[];
  };
  assert.deepEqual([status.runs, status.folded.length], [2, 2]);
  assert.equal(readdirSync(join(base, "status-deltas")).length, 4);
  assert.throws(() => makeStore({ ...config, pendingMarkerThreshold: 0 }), code("EVIDENCE_CONFIG"));
});

void test("network filesystems are refused", async (t) => {
  const { config } = fixture(t);
  for (const type of [0x6969, 0x517b, 0xff534d42, 0xfe534d42, 0x5346414f, 0x00c36400, 0x01021997])
    assert.throws(
      () =>
        makeStore(config, {
          statfs(path) {
            const { bsize, blocks, bavail } = statfsSync(path);
            return { type, bsize, blocks, bavail };
          },
        }),
      code("EVIDENCE_UNSUPPORTED_FILESYSTEM"),
    );
});

void test("each write records one diagnostics fragment per counter with the summed increment", async (t) => {
  const { config, base } = fixture(t);
  const store = open(config, {
    link() {
      throw Object.assign(new Error("EMLINK"), { code: "EMLINK" });
    },
  });
  await store.withDurableRun(options, async ({ dir }) => {
    writeFileSync(join(dir, "a"), "one");
    writeFileSync(join(dir, "b"), "two");
  });
  const names = readdirSync(join(base, "diagnostics"));
  assert.equal(names.length, 1);
  assert.match(
    names[0] ?? "",
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.json$/u,
  );
  const fragment = JSON.parse(readFileSync(join(base, "diagnostics", names[0] ?? ""), "utf8")) as {
    version: number;
    name: string;
    value: number;
  };
  assert.deepEqual(
    [fragment.version, fragment.name, fragment.value],
    [1, "agent_evidence_emlink_fallback_total", 2],
  );
});

void test("the intent names the change-request link, which is withdrawn if the run vanishes", async (t) => {
  const { config, base, root } = fixture(t);
  let intent: { changeRequest?: unknown } = {};
  const store = open(config, {
    checkpoint(step) {
      if (step === "day") {
        const [stage = ""] = readdirSync(join(base, "incoming"));
        intent = JSON.parse(
          readFileSync(join(base, "incoming", stage, ".intent.json"), "utf8"),
        ) as {
          changeRequest?: unknown;
        };
      }
      if (step === "published") {
        // Prune moves the run away before its link is checked.
        const [id = ""] = readdirSync(join(base, "runs"));
        renameSync(join(base, "runs", id), join(root, "moved"));
      }
    },
  });
  await assert.rejects(
    store.withDurableRun({ ...options, pr: 7 }, async () => 0),
    code("EVIDENCE_RUN_NOT_FOUND"),
  );
  assert.equal(intent.changeRequest, "pr-7");
  assert.deepEqual(listed(join(base, "links", "change-request", "pr-7")), []);
});

for (const queue of ["status-deltas", "diagnostics"]) {
  for (const invalid of [
    "version after fold",
    "negative quantity",
    "mismatched identity",
    "fractional quantity",
  ]) {
    void test(queue + " preserves and reports " + invalid, async (t) => {
      const { base, config } = fixture(t);
      const store = open(config, {
        link() {
          throw Object.assign(new Error("EMLINK"), { code: "EMLINK" });
        },
      });
      const { runId } = await write(store);
      const dir = join(base, queue);
      const path = join(dir, readdirSync(dir).join(""));
      const entry = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
      const status = join(base, "status.json");
      if (invalid === "version after fold") {
        fold(base, store.repo, 256);
        entry.version = 2;
      } else if (invalid === "mismatched identity") {
        if (queue === "diagnostics") entry.eventId = runId;
        else entry.runId = randomUUID();
      } else {
        entry[queue === "diagnostics" ? "value" : "logicalBytes"] =
          invalid === "negative quantity" ? -1000 : 1.5;
      }
      const text = JSON.stringify(entry);
      writeFileSync(path, text);
      const before = existsSync(status) ? readFileSync(status, "utf8") : undefined;
      assert.throws(
        () => fold(base, store.repo, 256),
        (error: unknown) =>
          code("EVIDENCE_IO")(error) && error instanceof Error && error.message.includes(path),
      );
      assert.equal(readFileSync(path, "utf8"), text);
      if (before !== undefined) assert.equal(readFileSync(status, "utf8"), before);
      else {
        const after = JSON.parse(readFileSync(status, "utf8")) as {
          runs: number;
          foldedEvents: string[];
        };
        assert.equal(after.runs, queue === "diagnostics" ? 1 : 0);
        assert.equal(after.foldedEvents.length, queue === "diagnostics" ? 0 : 1);
      }
    });
  }
}

for (const kind of ["hidden toJSON", "changing getter"]) {
  void test("keyed results refuse a " + kind + " before publication", async (t) => {
    const { base, config } = fixture(t);
    let reads = 0;
    const value =
      kind === "hidden toJSON"
        ? Object.defineProperty({ value: 1 }, "toJSON", { value: () => ({ value: 99 }) })
        : {
            get value() {
              return ++reads;
            },
          };
    await assert.rejects(
      open(config).withDurableRun({ ...options, idempotencyKey: "lossy" }, async () => value),
      code("EVIDENCE_INVALID_INPUT"),
    );
    assert.deepEqual(listed(join(base, "runs")), []);
    assert.deepEqual(listed(join(base, "idempotency")), []);
  });
}

void test("keyed results serialize once and return the same detached data on retry", async (t) => {
  const { config, base } = fixture(t);
  const store = open(config);
  const opts = { ...options, idempotencyKey: "stable" };
  let calls = 0;
  const value = Object.defineProperty({ value: 1 }, "toJSON", {
    value() {
      calls++;
      return { value: 1 };
    },
  });
  const first = await store.withDurableRun(opts, async () => value);
  value.value = 99;
  assert.deepEqual(first.result, { value: 1 });
  assert.deepEqual(
    (await store.withDurableRun(opts, async () => assert.fail())).result,
    first.result,
  );
  assert.equal(calls, 1);
  const receipt = JSON.parse(
    readFileSync(join(base, "idempotency", fingerprint("stable") + ".json"), "utf8"),
  ) as { data: { resultJson: string } };
  assert.equal(receipt.data.resultJson, '{"value":1}');
});

void test("a frozen producer error keeps the published run ID and original cause", async (t) => {
  const { base, config } = fixture(t);
  const store = open(config);
  const original = Object.freeze(new Error("producer"));
  const attempt = () =>
    store.withDurableRun(
      { ...options, idempotencyKey: "frozen", commitOnError: true },
      async () => {
        throw original;
      },
    );
  await assert.rejects(
    attempt(),
    (error: ToolError & { runId?: string }) =>
      error.code === "EVIDENCE_PRODUCER_FAILED" &&
      error.cause === original &&
      error.runId === listed(join(base, "runs"))[0],
  );
  const [runId] = listed(join(base, "runs"));
  assert.ok(runId !== undefined);
  await assert.rejects(attempt(), { code: "EVIDENCE_PRODUCER_FAILED", runId });
});

for (const bad of ["symlink", "invalid UTF-8", "unknown version", "oversized"]) {
  void test("a retry refuses a manifest with " + bad, async (t) => {
    const { root, config } = fixture(t);
    const store = open(config);
    const retry = () =>
      store.withDurableRun({ ...options, idempotencyKey: "metadata" }, async () => 42);
    const { directory, manifest } = await retry();
    const path = join(directory, "manifest.json");
    renameSync(path, join(root, "original"));
    if (bad === "symlink") symlinkSync(join(root, "original"), path);
    else if (bad === "invalid UTF-8")
      writeFileSync(
        path,
        Buffer.concat([
          Buffer.from(JSON.stringify(manifest).slice(0, -1) + ',"extra":"'),
          Buffer.from([0xff]),
          Buffer.from('"}'),
        ]),
      );
    else if (bad === "oversized") {
      writeFileSync(path, JSON.stringify(manifest));
      truncateSync(path, 128 * 1024 * 1024);
    } else writeFileSync(path, JSON.stringify({ ...manifest, version: 3 }));
    await assert.rejects(retry(), code("EVIDENCE_IO"));
  });
}

for (const field of ["reason", "ref", "actor", "combined", "escaped"]) {
  void test(
    "oversized " + field + " metadata is refused before staging without a key",
    async (t) => {
      const { base, config } = fixture(t);
      const text = "x".repeat(2 * 1024 * 1024);
      const pin = {
        ref: field === "ref" ? text : field === "combined" ? text.slice(0, 600000) : "case",
        reason:
          field === "reason"
            ? text
            : field === "combined"
              ? text.slice(0, 600000)
              : field === "escaped"
                ? "a" + "\n".repeat(600000)
                : "proof",
      };
      let staged = false;
      const store = open(config, {
        checkpoint(step) {
          if (step === "stage") staged = true;
        },
      });
      await assert.rejects(
        store.withDurableRun(
          { ...options, pin, actor: { agentRunId: field === "actor" ? text : "worker" } },
          async () => 0,
        ),
        code("EVIDENCE_INVALID_INPUT"),
      );
      assert.equal(staged, false);
      for (const dir of ["incoming", "runs", "pins"]) assert.deepEqual(listed(join(base, dir)), []);
    },
  );
}

void test("a result larger than the receipt limit releases the key and publishes nothing", async (t) => {
  const { config, base } = fixture(t);
  const store = open(config);
  const opts = { ...options, idempotencyKey: "large-result" };
  await assert.rejects(
    store.withDurableRun(opts, async () => "x".repeat(2 * 1024 * 1024)),
    code("EVIDENCE_INVALID_INPUT"),
  );
  for (const dir of ["incoming", "runs", "idempotency"])
    assert.deepEqual(listed(join(base, dir)), []);
  assert.equal((await store.withDurableRun(opts, async () => 42)).result, 42);
});

void test("a manifest over the small record limit remains readable on replay", async (t) => {
  const { config } = fixture(t);
  const store = open(config);
  const opts = { ...options, idempotencyKey: "large-manifest" };
  const text = "x".repeat(2 * 1024 * 1024);
  const run = await store.withDurableRun(opts, async ({ addExtension }) => {
    addExtension("details", text);
    return 1;
  });
  const replay = await store.withDurableRun(opts, async () => assert.fail());
  assert.equal(replay.runId, run.runId);
  assert.equal(replay.manifest.extensions.details, text);
});

for (const field of ["pinId", "runIds", "different run"]) {
  void test("replay refuses a stored pin with invalid " + field + " before indexing", async (t) => {
    const { config, base } = fixture(t);
    const store = open(config, {
      checkpoint(step) {
        if (step === "published") throw new Error("interrupted");
      },
    });
    const opts = { ...options, idempotencyKey: "bad-pin", pin: { ref: "case", reason: "proof" } };
    const writeRun = () => store.withDurableRun(opts, async () => 1);
    await assert.rejects(writeRun(), /interrupted/u);
    const path = join(base, "idempotency", fingerprint(opts.idempotencyKey) + ".json");
    const receipt = JSON.parse(readFileSync(path, "utf8")) as {
      data: { unfinished: { pin: { pinId: string; runIds: string[] } } };
    };
    const pin = receipt.data.unfinished.pin;
    if (field === "pinId") pin.pinId = "../unexpected";
    else
      pin.runIds =
        field === "runIds"
          ? []
          : ["20000101T000000Z-00000000-0000-7000-8000-000000000000-00000000"];
    writeFileSync(path, JSON.stringify(receipt));
    await assert.rejects(writeRun(), code("EVIDENCE_RECOVERY_REQUIRED"));
    assert.equal(existsSync(join(base, "unexpected.json")), false);
    assert.deepEqual(listed(join(base, "pins")), []);
    assert.deepEqual(listed(join(base, "links", "producer")), []);
    assert.equal(listed(join(base, "incoming")).length, 1);
  });
}

void test("lost committed directory stops install", async (t) => {
  const { base, config } = fixture(t);
  let attempts = 0;
  await assert.rejects(
    write(
      open(config, {
        checkpoint(step) {
          if (step === "blob") {
            assert.ok(++attempts < 5);
            rmSync(
              join(
                base,
                "incoming",
                readdirSync(join(base, "incoming")).join(""),
                "committed/files/nested",
              ),
              { recursive: true, force: true },
            );
          }
        },
      }),
    ),
    code("EVIDENCE_INVALID_INPUT"),
  );
});

void test("folds past invalid and in-flight deltas", async (t) => {
  const { base, config } = fixture(t);
  const store = open(config);
  const dir = join(base, "status-deltas");
  await write(store);
  fold(base, store.repo, 1);
  writeFileSync(join(dir, "bad.json"), "{}");
  for (let i = 0; i < 3; i++) {
    const run = await write(store);
    const marker = JSON.parse(readFileSync(join(dir, run.runId + ".json"), "utf8")) as {
      stage: string;
    };
    renameSync(run.directory, join(base, "incoming", marker.stage));
  }
  await write(store);
  // One record per pass, including pending and invalid records.
  let reported = false;
  for (let i = 0; i < 6; i++) {
    try {
      fold(base, store.repo, 1);
    } catch (error) {
      assert.ok(code("EVIDENCE_IO")(error));
      reported = true;
    }
  }
  assert.ok(reported);
  assert.equal(
    (JSON.parse(readFileSync(join(base, "status.json"), "utf8")) as { runs: number }).runs,
    2,
  );
  assert.equal(readdirSync(dir).length, 4);
  assert.throws(() => open({ ...config, pendingMarkerThreshold: 11000 }), code("EVIDENCE_CONFIG"));
});

void test("escaped producer failure fits alongside a large pin", async (t) => {
  const { config } = fixture(t);
  const store = open(config);
  const error = new Error("\u0001".repeat(2000));
  const opts = {
    ...options,
    idempotencyKey: "escape",
    commitOnError: true,
    pin: { ref: "a", reason: "x".repeat(1044000) },
  };
  await assert.rejects(
    store.withDurableRun(opts, async () => {
      throw error;
    }),
    (e) => e === error && "runId" in error,
  );
  await assert.rejects(
    store.withDurableRun(opts, async () => 0),
    (e) => e instanceof Error && e.message.includes("Producer failed"),
  );
});

void test("install retries a blob recreated before the ENOENT handler", async (t) => {
  const { config } = fixture(t);
  let fired = false;
  await write(
    open(config, {
      link(src, dst) {
        if (!fired && String(src).includes("/blobs/sha256/")) {
          fired = true;
          const aside = String(src) + ".gc";
          renameSync(src, aside);
          try {
            linkSync(src, dst);
          } finally {
            renameSync(aside, src);
          }
        }
        linkSync(src, dst);
      },
    }),
  );
  assert.ok(fired);
});

void test("retired delta removal failure cannot double-count usage", async (t) => {
  const { config, base } = fixture(t);
  const store = open(config);
  const { runId } = await write(store);
  const path = join(base, "status-deltas", runId + ".json");
  const data = readFileSync(path);
  fold(base, store.repo, 2);
  writeFileSync(path, data);
  const remove = fs.rmSync;
  fs.rmSync = (file, options) => {
    if (file === path) throw Object.assign(new Error("read-only"), { code: "EROFS" });
    remove(file, options);
  };
  syncBuiltinESMExports();
  try {
    assert.throws(() => fold(base, store.repo, 2), /read-only/u);
  } finally {
    fs.rmSync = remove;
    syncBuiltinESMExports();
  }
  const s = snapshot(base, store.repo);
  assert.equal(s.runs, 1);
  assert.deepEqual(s.folded, [runId]);
});

void test("fold bounds examined pending records per batch", async (t) => {
  const { config, base } = fixture(t);
  const store = open(config);
  for (let i = 0; i < 3; i++) {
    const run = await write(store);
    const { stage } = JSON.parse(
      readFileSync(join(base, "status-deltas", run.runId + ".json"), "utf8"),
    ) as { stage: string };
    renameSync(run.directory, join(base, "incoming", stage));
  }
  const seen = new Set<string>();
  for (let i = 0; i < 3; i++) {
    let examined = 0;
    fold(base, store.repo, 1, (id) => {
      examined++;
      seen.add(id);
    });
    assert.equal(examined, 1);
  }
  assert.equal(seen.size, 3);
});

void test("producer totals include overflow within 256 keys", (t) => {
  const { base } = fixture(t);
  const s = snapshot(base, "test");
  for (let i = 0; i < 300; i++)
    addUsage(s, String(i), { producer: "producer-" + i, logicalBytes: 1 });
  assert.equal(Object.keys(s.byProducer).length, 256);
  assert.equal(s.byProducer.other?.runs, 45);
  assert.equal(s.runs, 300);
});
