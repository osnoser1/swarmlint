import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { fingerprint, ToolError } from "../shared/index.ts";
import { createEvidenceStore, type StoreConfig, type EvidenceStore } from "./index.ts";
import { makeStore } from "./store.ts";

delete process.env.AGENT_EVIDENCE_ROOT;
const options = { repo: "example/project", producer: "test-run", actor: { agentRunId: "worker" } };
const policy = {
  inspectPath() {},
  inspector() {
    return { update() {}, finish() {} };
  },
};
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "evidence-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = { root, policy, quotas: { diskHeadroomBytes: 0 } };
  const base = join(root, "v2/github.com", options.repo);
  const sha = fingerprint("data");
  return { root, config, base, blob: join(base, "blobs", "sha256", sha.slice(0, 2), sha) };
}
function write(store: EvidenceStore, content = "data") {
  return store.withDurableRun(options, async ({ dir }) => {
    mkdirSync(join(dir, "nested"));
    writeFileSync(join(dir, "nested", "file"), content);
  });
}
function mode(path: string) {
  return statSync(path).mode & 0o777;
}
function refusal(error: unknown) {
  return error instanceof ToolError && error.nextAction.length > 0;
}

void test("seal each inode before either link", async (t) => {
  const { config, blob } = fixture(t);
  let links = 0;
  const store = makeStore(config, {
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
  const { directory } = await write(makeStore(config));
  for (const path of ["", "files", "files/nested"])
    assert.equal(mode(join(directory, path)), 0o700);
  rmSync(directory, { recursive: true });
  assert.equal(statSync(blob).nlink, 1);
});

void test("preflight refuses every split device before staging", async (t) => {
  const { config } = fixture(t);
  for (const name of ["incoming", "runs", "blobs", "trash", "quarantine"]) {
    await assert.rejects(
      write(makeStore(config, { device: (path) => (path.endsWith("/" + name) ? 1 : 2) })),
      refusal,
    );
  }
});

for (const code of ["EMLINK", "EPERM", "ENOTSUP"]) {
  void test(code + " falls back and skips empty blobs", async (t) => {
    const { config, base, blob } = fixture(t);
    const store = makeStore(config, {
      link(from, to) {
        if (String(from) === blob) throw Object.assign(new Error(code), { code });
        linkSync(from, to);
      },
    });
    const empty = await write(store, "");
    assert.equal(empty.manifest.files[0]?.sha256, fingerprint(""));
    assert.deepEqual(readdirSync(join(base, "blobs")), []);
    const run = await write(store);
    assert.equal(run.manifest.dedupMode, code === "EMLINK" ? "hardlink" : "copy-fallback");
    assert.equal(store.diagnostics.agent_evidence_emlink_fallback_total, code === "EMLINK" ? 1 : 0);
    const file = join(run.directory, "files/nested/file");
    assert.equal(mode(file), 0o400);
    assert.equal(readFileSync(file, "utf8"), "data");
    assert.equal(statSync(file).ino === statSync(blob).ino, code === "EMLINK");
  });
}

void test("committed link exists before staging releases its link", async (t) => {
  const { config, blob } = fixture(t);
  const counts: number[] = [];
  await write(
    makeStore(config, {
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
  const store = makeStore(config, {
    checkpoint(step) {
      if (step === "repair") assert.ok(existsSync(join(base, "store.lock.sqlite.lock")));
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
  assert.equal(store.diagnostics.invalid_blob_repairs_total, 3);
});

void test("receipt replays result, indexes and pin once, then replaces a stale receipt", async (t) => {
  const { config, base } = fixture(t);
  const store = createEvidenceStore(config);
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
  assert.deepEqual(await retry(), first);
  assert.equal(calls, 1);
  assert.equal(first.manifest.extensions.unit, "seconds");
  assert.equal(readdirSync(join(base, "pins")).length, 1);
  for (const [kind, key] of Object.entries({
    producer: options.producer,
    agent: fingerprint("worker"),
    "change-request": "pr-12",
    "by-day": first.manifest.createdAt.slice(0, 10),
  })) {
    const pointer = join(base, "links", kind, key, first.runId + ".json");
    assert.equal(mode(pointer), 0o600);
    assert.deepEqual(JSON.parse(readFileSync(pointer, "utf8")), {
      version: 1,
      runId: first.runId,
      producer: options.producer,
      agentRunId: "worker",
      createdAt: first.manifest.createdAt,
      logicalBytes: 0,
      fileCount: 0,
    });
  }
  await assert.rejects(
    store.withDurableRun({ ...opts, pr: 13 }, async () => 0),
    { code: "IDEMPOTENCY_CONFLICT" },
  );
  rmSync(first.directory, { recursive: true });
  assert.equal((await retry()).result, 2);
  assert.equal((await retry()).result, 2);
});

void test("guard sees each chunk before blob publication and requires explicit single-file approval", async (t) => {
  const { config, base, root } = fixture(t);
  let chunks = 0;
  const restricted = new ToolError("RESTRICTED", "Restricted file.", "Submit redacted text.");
  const store = createEvidenceStore({
    ...config,
    policy: {
      inspectPath(path) {
        assert.equal(path, "input");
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
  });
  const input = join(root, "input");
  writeFileSync(input, Buffer.alloc(65537));
  await assert.rejects(store.putFiles(options, [input]), restricted);
  assert.equal(chunks, 2);
  for (const name of ["incoming", "runs", "blobs"])
    assert.deepEqual(readdirSync(join(base, name)), []);
  const approved = { ...options, approveSensitive: true, approvalReason: "manual" };
  await assert.rejects(store.putFiles(approved, [input, input]), refusal);
  const { manifest } = await store.putFiles(approved, [input]);
  assert.equal(manifest.sensitivityOverride.reason, "manual");
  assert.equal(manifest.files[0]?.sourcePath, input);
  assert.equal(mode(input), 0o666 & ~process.umask());
});

void test("refuse unsafe roots, keys, links, policies and limits with recovery actions", async (t) => {
  const { config, root } = fixture(t);
  assert.throws(() => createEvidenceStore({ root } as StoreConfig), refusal);
  assert.throws(() => makeStore({ ...config, root: join(import.meta.dirname, "inside") }), refusal);
  const store = makeStore(config);
  for (const invalid of [{ repo: "../escape" }, { producer: "../bad" }, { maxBytes: 1073741825 }]) {
    await assert.rejects(
      store.withDurableRun({ ...options, ...invalid }, async () => 0),
      refusal,
    );
  }
  await assert.rejects(
    store.withDurableRun({ ...options, maxBytes: 1 }, async ({ dir }) =>
      writeFileSync(join(dir, "a"), "ab"),
    ),
    refusal,
  );
  await assert.rejects(
    store.withDurableRun(options, async ({ dir }) => symlinkSync(root, join(dir, "outside"))),
    refusal,
  );
  await assert.rejects(
    write(makeStore({ ...config, quotas: { diskHeadroomBytes: Number.MAX_SAFE_INTEGER } })),
    { code: "EVIDENCE_DISK_HEADROOM" },
  );
});

void test("producer failures always surface, with optional diagnostic publication", async (t) => {
  const { base, config } = fixture(t);
  for (const commitOnError of [false, true]) {
    await assert.rejects(
      makeStore(config).withDurableRun({ ...options, commitOnError }, async ({ dir }) => {
        writeFileSync(join(dir, "proof"), "failed");
        throw new Error("producer failed");
      }),
      /producer failed/u,
    );
    assert.equal(readdirSync(join(base, "runs")).length, Number(commitOnError));
    assert.deepEqual(readdirSync(join(base, "incoming")), []);
  }
});

void test("a pending receipt excludes a live retry and releases on failure", async (t) => {
  const { config } = fixture(t);
  const store = makeStore(config);
  const opts = { ...options, idempotencyKey: "retry" };
  await assert.rejects(
    store.withDurableRun(opts, async () => {
      await assert.rejects(
        store.withDurableRun(opts, async () => 0),
        { code: "EVIDENCE_IN_PROGRESS" },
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
  const store = makeStore(config, {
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
  const baseDir = join(root, "input");
  mkdirSync(join(baseDir, "logs"), { recursive: true });
  writeFileSync(join(baseDir, "logs", "one"), "a");
  const store = makeStore(config);
  const run = await store.putFiles({ ...options, baseDir }, ["logs"]);
  assert.equal(run.manifest.files[0]?.path, "logs/one");
  await assert.rejects(store.putFiles({ ...options, baseDir }, ["logs", "logs/one"]), refusal);
});

void test("a late mutation in a staged file aborts publication", async (t) => {
  const { base, config } = fixture(t);
  let file = "";
  const store = makeStore(config, {
    checkpoint(step) {
      if (step === "linked") {
        chmodSync(file, 0o600);
        writeFileSync(file, "changed");
      }
    },
  });
  await assert.rejects(
    store.withDurableRun(options, async ({ dir }) => {
      file = join(dir, "changing");
      writeFileSync(file, "stable");
    }),
    refusal,
  );
  assert.deepEqual(readdirSync(join(base, "runs")), []);
});

void test("the day pointer exists before publication and the writer leaves status to maintenance", async (t) => {
  const { base, config } = fixture(t);
  let checked = false;
  const store = makeStore(config, {
    checkpoint(step) {
      if (step === "day") {
        assert.deepEqual(readdirSync(join(base, "runs")), []);
        const days = join(base, "links/by-day");
        assert.equal(readdirSync(join(days, readdirSync(days).join(""))).length, 1);
        checked = true;
      }
    },
  });
  await write(store);
  assert.equal(checked, true);
  assert.equal(existsSync(join(base, "status.json")), false);
});

void test("a returned policy refusal stops reuse of already stored bytes", async (t) => {
  const { config, base } = fixture(t);
  await write(makeStore(config));
  const restricted = makeStore({
    ...config,
    policy: {
      ...policy,
      inspector() {
        return {
          update() {},
          finish() {
            return { ok: false, ruleId: "restricted", nextAction: "Submit redacted text." };
          },
        };
      },
    },
  });
  await assert.rejects(write(restricted), {
    code: "EVIDENCE_RESTRICTED",
    file: "nested/file",
    ruleId: "restricted",
  });
  assert.equal(readdirSync(join(base, "runs")).length, 1);
});
