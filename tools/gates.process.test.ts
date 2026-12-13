import assert from "node:assert/strict";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { runCommandAsync } from "./git.ts";

await test("gates summarize success and retain capped failure output", async (t) => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "swarmready-gates-test-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  assert.equal((await runCommandAsync("git", ["init", "--quiet"], cwd)).status, 0);
  await Promise.all(
    ["gates.ts", "git.ts", "diagnostic.ts"].map((file) =>
      copyFile(new URL(`./${file}`, import.meta.url), path.join(cwd, file)),
    ),
  );
  const scripts = {
    "format:check": "node -e 'console.log(1)'",
    lint: "node -e 'console.log(1)'",
    typecheck: "node -e 'console.log(1)'",
    test: "node -e 'console.log(1)'",
    check: "node -e 'console.log(1)'",
  };
  const manifest = path.join(cwd, "package.json");
  await writeFile(manifest, JSON.stringify({ type: "module", scripts }));
  const green = await runCommandAsync(process.execPath, ["gates.ts"], cwd);
  assert.equal(green.status, 0, green.stderr);
  assert.match(green.stdout, /^swarmready-check\(gates\): passed \(\d+\.\d+s\)\n$/u);
  assert.equal(green.stderr, "");

  scripts.test = "node -e 'console.error(\"UNEXPECTED TEST RUN\"); process.exitCode = 1'";
  scripts["format:check"] =
    "node -e 'console.log(Array(45).fill(7).join(String.fromCharCode(10))); process.exitCode = 1'";
  await writeFile(manifest, JSON.stringify({ type: "module", scripts }));
  const red = await runCommandAsync(process.execPath, ["gates.ts"], cwd);
  assert.equal(red.status, 1);
  assert.equal(red.stdout, "");
  assert.match(red.stderr, /test\): skipped because a prerequisite gate failed/u);
  assert.doesNotMatch(red.stderr, /UNEXPECTED TEST RUN/u);
  assert.equal(red.stderr.match(/^7$/gmu)?.length, 40);
  assert.equal(red.stderr.trimEnd().split("\n").at(-1), "Next: pnpm format");
  const log = /full output: (.*)\)$/mu.exec(red.stderr)?.[1];
  assert.ok(log !== undefined);
  t.after(() => rm(path.dirname(log), { recursive: true, force: true }));
  assert.equal((await readFile(log, "utf8")).match(/^7$/gmu)?.length, 45);

  scripts["format:check"] = "node -e 'console.log(1)'";
  scripts.test = "env -u NODE_TEST_CONTEXT node --test --test-reporter=spec fixture.test.js";
  await writeFile(
    path.join(cwd, "fixture.test.js"),
    `
    import { test } from "node:test";
    for (let index = 0; index < 50; index++) test(\`passing test \${index}\`, () => {});
    test("late failing test", () => { throw new Error("fixture failure"); });
  `,
  );
  await writeFile(manifest, JSON.stringify({ type: "module", scripts }));
  const failedTest = await runCommandAsync(process.execPath, ["gates.ts", "--json"], cwd);
  assert.equal(failedTest.status, 1, failedTest.stdout + failedTest.stderr);
  const reports = failedTest.stdout
    .trim()
    .split("\n")
    .map(
      (line) =>
        JSON.parse(line) as {
          check: string;
          severity: string;
          details: string[];
          truncated: number;
          log: string;
        },
    );
  assert.deepEqual(
    reports.map(({ check, severity }) => [check, severity]),
    [
      ["format:check", "ok"],
      ["lint", "ok"],
      ["typecheck", "ok"],
      ["check", "ok"],
      ["test", "error"],
    ],
  );
  const testFailure = reports.at(-1);
  assert.ok(testFailure !== undefined);
  assert.match(testFailure.details.join("\n"), /late failing test/u);
  assert.ok(testFailure.truncated > 0);
  t.after(() => rm(path.dirname(testFailure.log), { recursive: true, force: true }));
});

await test(
  "gates time out sleeping scripts and their descendants",
  { timeout: 5000 },
  async (t) => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "swarmready-gates-timeout-"));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    assert.equal((await runCommandAsync("git", ["init", "--quiet"], cwd)).status, 0);
    for (const file of ["gates.ts", "git.ts", "diagnostic.ts"]) {
      await copyFile(new URL(`./${file}`, import.meta.url), path.join(cwd, file));
    }
    await writeFile(
      path.join(cwd, "fixture.js"),
      `import { spawn } from "node:child_process";
     import { writeFileSync } from "node:fs";
     const name = process.argv[2];
     writeFileSync(name + ".pid", String(process.pid));
     if (name === "parent") spawn(process.execPath, ["fixture.js", "grandchild"], { stdio: "inherit" });
     setTimeout(() => {}, 4500);`,
    );
    await writeFile(
      path.join(cwd, "package.json"),
      JSON.stringify({
        type: "module",
        scripts: {
          "format:check": "node fixture.js direct",
          lint: "node fixture.js parent",
          typecheck: "node -e ''",
          check: "node -e ''",
          test: "node -e ''",
        },
      }),
    );
    const result = await runCommandAsync(
      "env",
      ["SWARMREADY_GATE_TIMEOUT_MS=1000", process.execPath, "gates.ts", "--json"],
      cwd,
    );
    assert.equal(result.status, 2, result.stdout + result.stderr);
    for (const check of ["format:check", "lint"]) {
      assert.match(
        result.stdout,
        new RegExp(`"check":"${check}","severity":"error","problem":"Timed out after 1000 ms`, "u"),
      );
    }
    for (const name of ["direct", "parent", "grandchild"]) {
      const pid = Number(await readFile(path.join(cwd, `${name}.pid`), "utf8"));
      // A container's PID 1 may leave killed descendants as zombies.
      const status = await readFile(`/proc/${pid}/status`, "utf8").catch(() => "");
      if (status !== "") assert.match(status, /^State:\s+Z/mu);
      else assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    }
  },
);
