import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

await test("CLI resolves the repository root from its own location", async (t) => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "swarmready-cwd-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("./check.ts", import.meta.url));
  const result = spawnSync(process.execPath, [cli], { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(result.stdout + result.stderr, "");
});

await test("CLI caps findings and supports full and JSON output", async (t) => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "swarmready-pr-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("./check.ts", import.meta.url));
  const body = path.join(cwd, "a 'quoted' draft.md");
  const fixture = [192, 168, 1, 12].join(".");
  await writeFile(body, `${fixture}\n`.repeat(13));
  const compact = spawnSync(process.execPath, [cli, "--pr-body", body], { encoding: "utf8" });
  assert.equal(compact.status, 1);
  assert.equal(compact.stdout, "");
  assert.equal(compact.stderr.match(/private IPv4 address/gu)?.length, 10);
  assert.match(compact.stderr, /… 3 more \(rerun with --full\)/u);
  assert.match(
    compact.stderr.trimEnd().split("\n").at(-1) ?? "",
    /^Next: node tools\/check.ts --full/u,
  );
  const full = spawnSync(process.execPath, [cli, "--pr-body", body, "--full", "--json"], {
    encoding: "utf8",
  });
  assert.equal(full.status, 1);
  assert.equal(full.stderr, "");
  const report: unknown = JSON.parse(full.stdout);
  assert.ok(report !== null && typeof report === "object" && "details" in report);
  assert.ok(Array.isArray(report.details));
  assert.equal(report.details.length, 13);
});
