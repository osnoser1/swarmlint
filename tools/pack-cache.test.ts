import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { runCommand } from "./git.ts";
import { reusePack } from "./pack-cache.ts";

void test("pack cache follows worktree bytes and preserves fresh CI builds", async (t) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "swarmready-pack-cache-test-"));
  const previous = { CI: process.env.CI, XDG_CACHE_HOME: process.env.XDG_CACHE_HOME };
  t.after(async () => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(temp, { recursive: true, force: true });
  });
  delete process.env.CI;
  process.env.XDG_CACHE_HOME = path.join(temp, "cache");
  const root = path.join(temp, "repo");
  await mkdir(path.join(root, "packages/swarmready"), { recursive: true });
  await mkdir(path.join(root, "rules"));
  await mkdir(path.join(root, "node_modules/.pnpm"), { recursive: true });
  const installedLock = path.join(root, "node_modules/.pnpm/lock.yaml");
  await writeFile(installedLock, "installation one");
  const git = (...args: string[]) => {
    const result = runCommand("git", args, root);
    assert.equal(result.status, 0, result.stderr);
  };
  git("init", "--quiet");
  await writeFile(path.join(root, "packages/swarmready/package.json"), '{"version":"1.2.3"}');
  const source = path.join(root, "rules", "example.md");
  await writeFile(source, "first");
  git("add", "packages", "rules");
  const archive = "swarm-ax-swarmready-1.2.3.tgz";
  let builds = 0;
  async function run(): Promise<string> {
    const destination = await mkdtemp(path.join(temp, "consumer-"));
    const name = await reusePack(root, destination, async () => {
      builds++;
      await writeFile(path.join(destination, archive), String(builds));
      return archive;
    });
    return readFile(path.join(destination, name), "utf8");
  }

  assert.equal(await run(), "1");
  assert.equal(await run(), "1");
  await writeFile(source, "dirty");
  assert.equal(await run(), "2");
  const untracked = path.join(root, "rules", "untracked.md");
  await writeFile(untracked, "new");
  assert.equal(await run(), "3");
  await rm(untracked);
  assert.equal(await run(), "2");
  await rm(source);
  assert.equal(await run(), "4");
  await writeFile(installedLock, "installation two");
  assert.equal(await run(), "5");
  process.env.CI = "true";
  assert.equal(await run(), "6");
});
