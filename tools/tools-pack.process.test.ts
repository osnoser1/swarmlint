import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { repositoryRoot, runCommand } from "./git.ts";

void test(
  "packed tools expose schema and evidence alias",
  { skip: process.env.SWARMREADY_PACK_IT !== "1" },
  (t) => {
    const dir = mkdtempSync(join(tmpdir(), "tools-pack-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    function run(command: string, args: string[], cwd = dir) {
      const result = runCommand(command, args, cwd);
      assert.equal(result.status, 0, result.stdout + result.stderr);
      return result.stdout;
    }
    run(
      "pnpm",
      ["--filter", "@swarm-ax/swarmready-tools", "pack", "--pack-destination", dir],
      repositoryRoot(),
    );
    const archive = readdirSync(dir).find((file) => file.endsWith(".tgz"));
    assert.ok(archive !== undefined);
    writeFileSync(join(dir, "package.json"), "{}");
    run("npm", [
      "install",
      "--offline",
      "--no-audit",
      "--no-fund",
      "--ignore-scripts",
      "./" + archive,
    ]);
    const bin = join(dir, "node_modules", ".bin", "swarmready");
    const schema = JSON.parse(run(bin, ["schema"])) as { tools: { name: string }[] };
    assert.ok(schema.tools.some((tool) => tool.name === "evidence"));
    for (const tool of schema.tools) assert.ok(Buffer.byteLength(JSON.stringify(tool)) < 1024);
    const alias = bin + "-evidence";
    assert.equal(run(alias, ["--help"]), run(bin, ["evidence", "--help"]));
    assert.equal(run(alias, ["--help", "--json"]), run(bin, ["evidence", "--help", "--json"]));
  },
);
