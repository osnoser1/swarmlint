import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";

import type { EvidenceManifestV2 } from "../packages/swarmready-tools/src/evidence/index.ts";
import { fingerprint } from "../packages/swarmready-tools/src/shared/index.ts";

const source = `
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {makeStore} from "./store.ts";
const [root,step,value]=process.argv.slice(1);
delete process.env.AGENT_EVIDENCE_ROOT;
const policy={inspectPath(){},inspector(){return {update(){},finish(){}}}};
const store=makeStore({root,policy,quotas:{diskHeadroomBytes:0}},{
 checkpoint(name){if(name===step)process.kill(process.pid,"SIGKILL")}
});
await store.withDurableRun({producer:"test",worktree:root+"-checkout",idempotencyKey:value},async({dir})=>{
 writeFileSync(join(dir,"same"),"same");
 writeFileSync(join(dir,"different"),value);
});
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
  function child(step: string, value: string) {
    return promisify(execFile)(
      process.execPath,
      ["--input-type=module", "-e", source, root, step, value],
      {
        cwd: join(import.meta.dirname, "../packages/swarmready-tools/src/evidence"),
      },
    );
  }
  return { base, blob, child };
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

void test("concurrent writers share an inode and publish complete branch pointers", async (t) => {
  const { base, blob, child } = fixture(t);
  await Promise.all(Array.from({ length: 8 }, (_, i) => child("", String(i))));
  assert.equal(verify(base), 8);
  assert.equal(statSync(blob).nlink, 9);
  assert.equal(readdirSync(join(base, "links/branch", fingerprint("test"))).length, 8);
  assert.deepEqual(readdirSync(join(base, "incoming")), []);
});

for (const step of [
  "receipt",
  "preflight",
  "stage",
  "blob",
  "linked",
  "manifest",
  "day",
  "published",
  "indexed",
  "repair",
]) {
  void test("SIGKILL at " + step + " leaves only complete runs and permits retry", async (t) => {
    const { base, blob, child } = fixture(t);
    if (step === "repair") {
      await child("", "seed");
      // Leave a corrupt orphan to exercise repair without damaging any run.
      rmSync(join(base, "runs"), { recursive: true });
      chmodSync(blob, 0o600);
      writeFileSync(blob, "oops");
      chmodSync(blob, 0o400);
    }
    await assert.rejects(child(step, "attempt"), { signal: "SIGKILL" });
    if (step === "stage") {
      const incoming = join(base, "incoming");
      const owner = JSON.parse(
        readFileSync(join(incoming, readdirSync(incoming).join(""), ".owner.json"), "utf8"),
      ) as { processToken: string };
      assert.ok(owner.processToken.length > 0);
    }
    await child("", "attempt");
    assert.equal(verify(base), 1);
  });
}
