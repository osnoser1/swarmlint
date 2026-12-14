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
  const terms = path.join(cwd, "terms.txt");
  await writeFile(terms, "");
  const result = spawnSync(process.execPath, [cli], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, SWARMREADY_PRIVATE_TERMS_FILE: terms },
  });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(result.stdout + result.stderr, "");

  const absent = spawnSync(process.execPath, [cli], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, HOME: cwd, USERPROFILE: cwd, SWARMREADY_PRIVATE_TERMS_FILE: "" },
  });
  assert.equal(absent.status, 0);
  assert.equal(absent.stdout, "");
  assert.equal(
    absent.stderr,
    "swarmready-check(privacy): private-term scan skipped (no terms file found).\n",
  );
});

await test("CLI caps findings and supports full and JSON output", async (t) => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "swarmready-pr-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("./check.ts", import.meta.url));
  const body = path.join(cwd, "a 'quoted' draft.md");
  const terms = path.join(cwd, "terms.txt");
  await writeFile(terms, "");
  const options = {
    encoding: "utf8",
    env: { ...process.env, SWARMREADY_PRIVATE_TERMS_FILE: terms },
  } as const;
  await writeFile(body, "Issue body with no PR sections.\n");
  const issue = spawnSync(process.execPath, [cli, "--pr-body", body], options);
  assert.equal(issue.status, 0, issue.stderr);
  assert.equal(issue.stdout + issue.stderr, "");

  const advisory = spawnSync(
    process.execPath,
    [cli, "--pr-body", body, "--pr-sections", body],
    options,
  );
  assert.equal(advisory.status, 0, advisory.stderr);
  assert.equal(advisory.stdout, "");
  assert.equal(advisory.stderr.trimEnd().split("\n").length, 5);
  assert.match(advisory.stderr, /Missing or empty "## Summary"/u);

  const fixture = [192, 168, 1, 12].join(".");
  await writeFile(body, `${fixture}\n`.repeat(13));
  const compact = spawnSync(process.execPath, [cli, "--pr-body", body], options);
  assert.equal(compact.status, 1);
  assert.equal(compact.stdout, "");
  assert.equal(compact.stderr.match(/private IPv4 address/gu)?.length, 10);
  assert.match(compact.stderr, /… 3 more \(rerun with --full\)/u);
  assert.match(
    compact.stderr.trimEnd().split("\n").at(-1) ?? "",
    /^Next: node tools\/check.ts --full/u,
  );
  const json = spawnSync(process.execPath, [cli, "--pr-body", body, "--json"], options);
  assert.equal(json.status, 1);
  const capped: unknown = JSON.parse(json.stdout);
  assert.ok(capped !== null && typeof capped === "object" && "details" in capped);
  assert.ok(Array.isArray(capped.details));
  assert.equal(capped.details.length, 10);
  assert.ok("truncated" in capped);
  assert.equal(capped.truncated, 3);
  const full = spawnSync(process.execPath, [cli, "--pr-body", body, "--full", "--json"], options);
  assert.equal(full.status, 1);
  assert.equal(full.stderr, "");
  const report: unknown = JSON.parse(full.stdout);
  assert.ok(report !== null && typeof report === "object" && "details" in report);
  assert.ok(Array.isArray(report.details));
  assert.equal(report.details.length, 13);
  assert.ok("truncated" in report);
  assert.equal(report.truncated, 0);
  assert.ok(!("next" in report));

  for (const args of [["--invalid"], ["--pr-body", "missing.md"]]) {
    const invalid = spawnSync(process.execPath, [cli, ...args], options);
    assert.equal(invalid.status, 2);
    assert.equal(invalid.stderr.trim().split("\n").length, 1);
    assert.ok(invalid.stderr.includes(args.at(-1) ?? ""));
    assert.match(invalid.stderr, /Usage: node tools\/check.ts/u);
    assert.doesNotMatch(invalid.stderr, /TypeError/u);
  }
});
