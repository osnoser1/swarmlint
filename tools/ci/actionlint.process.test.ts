import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

await test(
  "actionlint reports an invalid workflow and stays silent after repair",
  {
    skip: process.env.SWARMREADY_ACTIONLINT_IT !== "1",
  },
  async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), "actionlint-fixture-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    await mkdir(path.join(root, ".git"));
    await mkdir(path.join(root, ".github/workflows"), { recursive: true });
    const file = path.join(root, ".github/workflows/test.yml");
    const source =
      "on: push\njobs:\n  check:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n";
    const runner = fileURLToPath(new URL("./actionlint.ts", import.meta.url));
    const run = () => spawnSync(process.execPath, [runner], { cwd: root, encoding: "utf8" });

    await writeFile(file, source.replace("run:", "invalid-key:"));
    const red = run();
    assert.equal(red.status, 1, red.stderr);
    assert.match(
      red.stderr,
      /\.github\/workflows\/test\.yml:6:\d+:.*step must run script.*run node tools\/ci\/actionlint\.ts/u,
    );

    await writeFile(file, source);
    const green = run();
    assert.equal(green.status, 0, green.stderr);
    assert.equal(green.stdout + green.stderr, "");
  },
);
