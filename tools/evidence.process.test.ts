import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";

import type {
  EvidenceManifestV2,
  PinRecord,
} from "../packages/swarmready-tools/src/evidence/index.ts";
import { makeStore } from "../packages/swarmready-tools/src/evidence/store.ts";
import { fingerprint, ToolError } from "../packages/swarmready-tools/src/shared/index.ts";

const source = `
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {makeStore} from "./store.ts";
const [root,step,value]=process.argv.slice(1);
delete process.env.AGENT_EVIDENCE_ROOT;
const policy={inspectPath(){},inspector(){return {update(){},finish(){}}}};
const store=makeStore({root,policy,quotas:{diskHeadroomBytes:0}},{
 checkpoint(name){if(name===step)process.kill(process.pid,"SIGKILL")}
}).openRepo({worktree:root+"-checkout"});
const run=await store.withDurableRun({producer:"test",pr:7,pin:{ref:"case",reason:"proof"},idempotencyKey:value},async({dir})=>{
 writeFileSync(join(dir,"same"),"same");
 writeFileSync(join(dir,"different"),value);
});
process.stdout.write(run.runId);
`;
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "store-"));
  const cwd = root + "-checkout";
  t.after(() => {
    for (const path of [root, cwd]) rmSync(path, { recursive: true, force: true });
  });
  function git(...args: string[]) {
    execFileSync("git", ["-C", cwd, ...args], { stdio: "pipe" });
  }
  execFileSync("git", ["init", "-q", "-b", "test", cwd]);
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
    "initial",
  );
  git("remote", "add", "origin", "ssh://EXAMPLE.org/owner/repo.git");
  const base = join(root, "v2/example.org/owner/repo");
  const sha = fingerprint("same");
  const blob = join(base, "blobs/sha256", sha.slice(0, 2), sha);
  async function child(step: string, value: string) {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["--input-type=module", "-e", source, root, step, value],
      { cwd: join(import.meta.dirname, "../packages/swarmready-tools/src/evidence") },
    );
    return stdout;
  }
  return { root, base, blob, child, worktree: cwd };
}
function verify(base: string) {
  const runs = join(base, "runs");
  const ids = readdirSync(runs);
  for (const id of ids) {
    const dir = join(runs, id);
    const m = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as EvidenceManifestV2;
    assert.equal(m.runId, id);
    assert.equal(m.version, 2);
    assert.equal(m.files.length, 2);
    for (const file of m.files) {
      const bytes = readFileSync(join(dir, "files", file.path));
      assert.equal(bytes.length, file.bytes);
      assert.equal(fingerprint(bytes), file.sha256);
    }
  }
  return ids.length;
}
// Every effect a completed write promises: pointers, delta, pin and a final receipt.
function complete(base: string, id: string, worktree: string, key: string) {
  const m = JSON.parse(
    readFileSync(join(base, "runs", id, "manifest.json"), "utf8"),
  ) as EvidenceManifestV2;
  for (const [kind, name] of [
    ["by-day", m.createdAt.slice(0, 10)],
    ["producer", "test"],
    ["branch", fingerprint("test")],
    ["worktree", fingerprint(worktree)],
    ["commit", m.source.headSha ?? ""],
    ["change-request", "pr-7"],
  ])
    assert.ok(existsSync(join(base, "links", kind ?? "", name ?? "", id + ".json")), kind);
  assert.ok(existsSync(join(base, "status-deltas", id + ".json")));
  const pins = readdirSync(join(base, "pins")).map(
    (name) => JSON.parse(readFileSync(join(base, "pins", name), "utf8")) as PinRecord,
  );
  assert.equal(pins.filter((pin) => pin.runIds.includes(id)).length, 1);
  const receipt = JSON.parse(
    readFileSync(join(base, "idempotency", fingerprint(key) + ".json"), "utf8"),
  ) as { state: string; data: { runId: string; unfinished?: unknown } };
  assert.deepEqual(
    [receipt.state, receipt.data.runId, receipt.data.unfinished],
    ["completed", id, undefined],
  );
  assert.deepEqual(readdirSync(join(base, "incoming")), []);
}

void test("concurrent writers share an inode and publish complete branch pointers", async (t) => {
  const { base, blob, child } = fixture(t);
  await Promise.all(Array.from({ length: 8 }, (_, i) => child("", String(i))));
  assert.equal(verify(base), 8);
  assert.equal(statSync(blob).nlink, 9);
  assert.equal(readdirSync(join(base, "links/branch", fingerprint("test"))).length, 8);
  assert.equal(readdirSync(join(base, "pins")).length, 8);
  assert.deepEqual(readdirSync(join(base, "incoming")), []);
});

for (const step of [
  "receipt",
  "preflight",
  "stage",
  "inspect",
  "blob",
  "linked",
  "manifest",
  "day",
  "published",
  "indexed",
  "repair",
]) {
  void test("SIGKILL at " + step + " leaves only complete runs and a retry finishes", async (t) => {
    const { base, blob, child, worktree } = fixture(t);
    if (step === "repair") {
      await child("", "seed");
      // Leave a corrupt orphan to exercise repair without damaging any run.
      rmSync(join(base, "runs"), { recursive: true });
      chmodSync(blob, 0o600);
      writeFileSync(blob, "oops");
      chmodSync(blob, 0o400);
    }
    await assert.rejects(child(step, "attempt"), { signal: "SIGKILL" });
    const killed = existsSync(join(base, "runs")) ? readdirSync(join(base, "runs")) : [];
    if (step === "stage") {
      const incoming = join(base, "incoming");
      const owner = JSON.parse(
        readFileSync(join(incoming, readdirSync(incoming).join(""), ".owner.json"), "utf8"),
      ) as { processToken: string };
      assert.ok(owner.processToken.length > 0);
    }
    const id = await child("", "attempt");
    assert.equal(verify(base), 1);
    // A run published before the kill is completed, not produced again.
    assert.deepEqual(killed, step === "published" || step === "indexed" ? [id] : []);
    complete(base, id, worktree, "attempt");
    if (step !== "repair") {
      // A rolled-back attempt leaves no pending day pointer or delta behind.
      assert.equal(readdirSync(join(base, "status-deltas")).length, 1);
      assert.equal(
        readdirSync(
          join(base, "links/by-day", id.slice(0, 4) + "-" + id.slice(4, 6) + "-" + id.slice(6, 8)),
        ).length,
        1,
      );
    }
  });
}

function checkout(t: TestContext, origin: string) {
  const cwd = mkdtempSync(join(tmpdir(), "checkout-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { stdio: "pipe" });
  git("init", "-q", "-b", "main");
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
    "initial",
  );
  git("remote", "add", "origin", origin);
  return realpathSync(cwd);
}

void test("a per-run worktree from another repo is refused before staging", async (t) => {
  const { root, base, worktree } = fixture(t);
  delete process.env.AGENT_EVIDENCE_ROOT;
  const policy = {
    inspectPath() {},
    inspector() {
      return { update() {}, finish() {} };
    },
  };
  const store = makeStore({ root, policy, quotas: { diskHeadroomBytes: 0 } }).openRepo({
    worktree,
  });
  const other = checkout(t, "https://git.example.com/other/repo.git");
  await assert.rejects(
    store.withDurableRun({ producer: "test", worktree: other }, async () => 0),
    (error: unknown) => error instanceof ToolError && error.code === "EVIDENCE_USAGE",
  );
  assert.deepEqual(
    existsSync(join(base, "incoming")) ? readdirSync(join(base, "incoming")) : [],
    [],
  );
  // Another checkout of the bound repo derives the same key and is accepted.
  const same = checkout(t, "https://Example.org/Owner/Repo.git");
  const run = await store.withDurableRun({ producer: "test", worktree: same }, async () => 0);
  assert.equal(run.manifest.source.worktree, same);
});
