import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { childProcess } from "../test/worktree-process.ts";
import { runtimeProbe, runtimeSentinel } from "./runtime.ts";

const cliPath = join(import.meta.dirname, "../cli.ts");
const { spawnSync } = childProcess;
const env: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};
delete env.SWARMREADY_NODE;
delete env.SWARMREADY_PACKAGE_ROOT;
delete env.SWARMREADY_LAUNCHER_NODE;

function fixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "retire-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo a");
  const git = (...args: string[]) => {
    const result = spawnSync("git", args, { env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  };
  git("init", "-q", "-b", "main", repo);
  git(
    "-C",
    repo,
    "-c",
    "user.name=T",
    "-c",
    "user.email=t@localhost",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "i",
  );
  git("-C", repo, "worktree", "add", "-q", "--detach", join(root, "topic"));
  return { root, repo };
}

type Envelope = {
  ok: boolean;
  data: { reason: string; next: string; verdict: string; message: string }[];
  error: { code: string; message: string; nextAction: string } | null;
};
function cli(preloads: string[], ...args: string[]) {
  const imports = preloads.flatMap((name) => [
    "--import",
    new URL("../test/" + name + ".ts", import.meta.url).href,
  ]);
  const result = spawnSync(process.execPath, [...imports, cliPath, "worktree", ...args], {
    env,
    encoding: "utf8",
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}
const parse = (stdout: string) => JSON.parse(stdout) as Envelope;

void test("retire on Linux Node.js keeps every checkout with retire-unavailable", (t) => {
  const { repo, root } = fixture(t);
  const result = cli([], "retire", "--repo-dir", repo, "--json");
  assert.equal(result.status, 1, result.stderr);
  const envelope = parse(result.stdout);
  assert.equal(envelope.ok, false);
  assert.equal(envelope.error?.code, "WORKTREE_ACTION_REQUIRED");
  assert.deepEqual(
    envelope.data.map((row) => [row.verdict, row.reason]),
    [["keep", "retire-unavailable"]],
  );
  const inventory = cli(["idle-process"], "inventory", "--repo-dir", repo, "--json");
  assert.equal(inventory.status, 0, inventory.stderr);
  assert.equal(parse(inventory.stdout).data.length, 2);
  assert.ok(realpathSync(join(root, "topic")));
  const usage = cli([], "retire", "--apply");
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /^WORKTREE_USAGE /u);
  const human = cli([], "retire", "--repo-dir", repo);
  assert.equal(human.status, 1);
  assert.match(
    human.stderr,
    /^WORKTREE_ACTION_REQUIRED Action required: retire-unavailable\. .* swarmready worktree inventory --repo-dir '.*\/repo a' --json\n$/u,
  );
});

void test("macOS retire keeps with platform-unsupported and inventory still works", (t) => {
  const { repo } = fixture(t);
  for (const preloads of [["darwin-platform"], ["darwin-platform", "bun-runtime"]]) {
    const result = cli(preloads, "retire", "--repo-dir", repo, "--path", "/x", "--json");
    assert.equal(result.status, 1, result.stderr);
    const [row] = parse(result.stdout).data;
    assert.equal(row?.reason, "platform-unsupported");
    // The next command is inventory, and it runs on macOS.
    assert.equal(row.next, "swarmready worktree inventory --repo-dir '" + repo + "' --json");
    const inventory = cli([...preloads, "idle-process"], "inventory", "--repo-dir", repo, "--json");
    assert.equal(inventory.status, 0, inventory.stderr);
    const rows = parse(inventory.stdout).data;
    assert.equal(rows.length, 2);
    for (const entry of rows) assert.equal(entry.verdict, "keep");
  }
});

void test("runtime-unsupported names the script and its next command advances", (t) => {
  const { repo } = fixture(t);
  const result = cli(["bun-runtime"], "retire", "--repo-dir", repo, "--json");
  assert.equal(result.status, 1, result.stderr);
  const [row] = parse(result.stdout).data;
  assert.equal(row?.reason, "runtime-unsupported");
  assert.ok(row.message.includes("found Bun 1.4.3 at " + process.execPath + "."), row.message);
  assert.ok(row.next.includes(cliPath), row.next);
  // Without SWARMREADY_NODE the shell names what is missing instead of looping.
  const unset = spawnSync("/bin/sh", ["-c", row.next], { env, encoding: "utf8" });
  assert.notEqual(unset.status, 0);
  assert.match(unset.stderr, /SWARMREADY_NODE: Node\.js 22\.17\.0 or later/u);
  // With a supported Node.js it reaches the Linux retire path.
  const advanced = spawnSync("/bin/sh", ["-c", row.next], {
    env: { ...env, SWARMREADY_NODE: process.execPath },
    encoding: "utf8",
  });
  assert.equal(advanced.status, 1, advanced.stderr);
  assert.equal(parse(advanced.stdout).data[0]?.reason, "retire-unavailable");
});

void test("a real Node.js prints the probe sentinel through a pipe", () => {
  const result = spawnSync(process.execPath, ["-e", runtimeProbe], { env, encoding: "utf8" });
  assert.deepEqual([result.status, result.stdout], [0, runtimeSentinel]);
  // Bun behind a node name prints its version and exits 1 instead.
  const bun = spawnSync(
    process.execPath,
    ["--import", new URL("../test/bun-runtime.ts", import.meta.url).href, "-e", runtimeProbe],
    { env, encoding: "utf8" },
  );
  assert.deepEqual([bun.status, bun.stdout], [1, "Bun 1.4.3"]);
});
