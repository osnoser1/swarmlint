import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { runCommand } from "./git.ts";

const script = fileURLToPath(new URL("./ratchet.ts", import.meta.url));

async function assertStopped(pid: number): Promise<void> {
  for (let attempt = 0; attempt < 80; attempt++) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(`Fixture process ${pid} survived ratchet shutdown.`);
}

function fixture(t: TestContext) {
  const root = mkdtempSync(path.join(os.tmpdir(), "ratchet-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  function git(cwd: string, ...args: string[]): string {
    const result = runCommand("git", args, cwd);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  function commit(message: string): string {
    git(repo, "add", ".");
    git(
      repo,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=noreply@example.invalid",
      "commit",
      "-m",
      message,
    );
    return git(repo, "rev-parse", "HEAD");
  }
  function write(file: string, text: string): void {
    writeFileSync(path.join(repo, file), text);
  }
  function check(base: string, cwd = repo, rule = "no-debugger") {
    return runCommand(process.execPath, [script, "--base", base, "--rule", rule], cwd);
  }

  git(root, "init", "--initial-branch=main", repo);
  return { root, repo, git, commit, write, check };
}

await test("reports a debugger introduced in a Vue script", (t) => {
  const { commit, write, check } = fixture(t);
  write("component.vue", "<script>\nconst value = 1;\n</script>\n");
  const base = commit("Base component");
  write("component.vue", "<script>\ndebugger;\n</script>\n");
  commit("Introduce debugger");
  const result = check(base);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /^component\.vue:2: .*1 added .*no-debugger/mu);
});

await test("reports debugger findings in Svelte scripts and Astro frontmatter", (t) => {
  const { commit, write, check } = fixture(t);
  write("component.svelte", "<script>\nconst value = 1;\n</script>\n");
  write("page.astro", "---\nconst value = 1;\n---\n");
  const base = commit("Base components");
  write("component.svelte", "<script>\ndebugger;\n</script>\n");
  write("page.astro", "---\ndebugger;\n---\n");
  commit("Introduce debuggers");
  const result = check(base);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /^component\.svelte:2: .*1 added .*no-debugger/mu);
  assert.match(result.stderr, /^page\.astro:2: .*1 added .*no-debugger/mu);
});

await test("ratchets committed fingerprints against the merge base", (t) => {
  const { root, repo, git, commit, write, check } = fixture(t);
  write("legacy.ts", "debugger;\ndebugger;\n");
  write("untouched.ts", "debugger;\n");
  write("original.ts", "debugger;\n");
  const fork = commit("Existing debt");
  write("legacy.ts", "export {};\n");
  commit("Target branch improves independently");
  git(repo, "switch", "-c", "topic", fork);
  write("legacy.ts", "debugger;\n");
  commit("Reduce debt on the topic branch");
  assert.deepEqual(check("main"), { status: 0, stdout: "", stderr: "" });

  write("legacy.ts", "debugger;\n".repeat(10));
  write("untracked.ts", "debugger;\n");
  assert.deepEqual(check("main"), { status: 0, stdout: "", stderr: "" });
  rmSync(path.join(repo, "untracked.ts"));

  write("legacy.ts", "debugger;\ndebugger;\ndebugger;\ndebugger;\n");
  write("new file.ts", "debugger;\n");
  renameSync(path.join(repo, "original.ts"), path.join(repo, "renamed.ts"));
  commit("Introduce regressions");
  const regression = check("main");
  assert.equal(regression.status, 1, regression.stderr);
  assert.equal(regression.stdout, "");
  const lines = regression.stderr.trimEnd().split("\n");
  assert.equal(lines.length, 4, regression.stderr);
  assert.match(lines.shift() ?? "", /^original\.ts: .*Removed path had 1 base finding/u);
  assert.match(lines[0] ?? "", /^legacy\.ts:3: .*2 added .*Remove the debugger statement/u);
  assert.match(lines[1] ?? "", /^new file\.ts:1: .*1 added/u);
  assert.match(
    lines[2] ?? "",
    /^renamed\.ts:1: .*1 added.*if the file was only renamed, fix the finding or move it in a separate change/u,
  );
  assert.match(
    lines[1] ?? "",
    /if the file was only renamed, fix the finding or move it in a separate change/u,
  );
  assert.doesNotMatch(lines[0] ?? "", /if the file was only renamed/u);

  const missing = check("missing-ref");
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /Fetch the requested --base ref/u);

  const shallow = path.join(root, "shallow");
  git(root, "clone", "--depth=1", pathToFileURL(repo).href, shallow);
  const incomplete = check("main", shallow);
  assert.equal(incomplete.status, 2);
  assert.match(incomplete.stderr, /git fetch --unshallow/u);
});

await test("rejects unknown or inactive rules before scanning", (t) => {
  const { repo, commit, write, check } = fixture(t);
  write("clean.ts", "export {};\n");
  commit("Initial source");
  for (const rule of [
    "no-such-rule",
    "no-debuger",
    "import/no-commonjs",
    "typescript/no-unsafe-assignment",
    "all",
  ]) {
    const invalid = check("HEAD", repo, rule);
    assert.equal(invalid.status, 2, invalid.stderr);
    assert.equal(invalid.stderr.trimEnd().split("\n").length, 1);
    assert.ok(invalid.stderr.includes(rule), invalid.stderr);
    assert.match(invalid.stderr, /oxlint --rules/u);
  }
  assert.deepEqual(check("HEAD", repo, "eslint/no-console"), { status: 0, stdout: "", stderr: "" });
});

await test("accepts a native rule without Oxlint agent environment variables", (t) => {
  const { root, repo, commit, write } = fixture(t);
  write("clean.ts", "export {};\n");
  const base = commit("Initial source");
  write("clean.ts", "export const value = 1;\n");
  commit("Change clean source");

  const result = spawnSync(process.execPath, [script, "--base", base, "--rule", "no-debugger"], {
    cwd: repo,
    encoding: "utf8",
    env: { PATH: process.env["PATH"], HOME: root, AGENT_EVIDENCE_ROOT_WITHIN: root },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
});

await test("identifies each file unscannable at the base or HEAD", (t) => {
  const { commit, write, check } = fixture(t);
  write("base syntax.ts", "const = ;\n");
  write("both.ts", "const = ;\n");
  const broken = commit("Invalid sources at the comparison base");
  write("base syntax.ts", "export {};\n");
  write("head syntax.ts", "const = ;\n");
  write("both.ts", "const = 1;\n");
  commit("Invalid sources at HEAD");
  const scan = check(broken);
  assert.equal(scan.status, 2, scan.stderr);
  assert.equal(scan.stderr.trimEnd().split("\n").length, 3);
  assert.match(scan.stderr, /^base syntax\.ts: .*merge base.*Fix its syntax/mu);
  assert.match(scan.stderr, /^both\.ts: .*merge base and HEAD.*Fix its syntax/mu);
  assert.match(scan.stderr, /^head syntax\.ts: .*at HEAD.*Fix its syntax/mu);
});

await test("reports syntax diagnostics with syntax repair guidance", (t) => {
  const { commit, write, check } = fixture(t);
  write("ambient.d.ts", "declare const a: number;\n");
  const base = commit("Valid declaration");
  write("ambient.d.ts", "declare const a: number;\na = 1;\n");
  commit("Add invalid ambient statement");
  const result = check(base);
  assert.notEqual(result.status, 0, result.stderr);
  assert.match(result.stderr, /fix the syntax/iu);
  assert.doesNotMatch(result.stderr, /Refactor the changed code to satisfy TS\(1036\)/u);
});

await test("ratchets suppressions and reports deletion of paths with debt", (t) => {
  const { repo, commit, write, check } = fixture(t);
  write("legacy.ts", "debugger;\ndebugger;\n");
  write("untouched.ts", "debugger;\n");
  const fork = commit("Existing debt");
  write("legacy.ts", "// oxlint-disable-next-line no-debugger -- fixture\ndebugger;\n");
  write("batch.ts", "/* eslint-disable */\ndebugger;\n");
  write("string.ts", 'export const sample = "// oxlint-disable no-debugger";\n');
  write("other.ts", "// oxlint-disable-next-line no-console\nexport {};\n");
  const suppressions = commit("Try to hide diagnostics with new directives");
  const suppressed = check(fork);
  assert.equal(suppressed.status, 1, suppressed.stderr);
  assert.equal(suppressed.stderr.trimEnd().split("\n").length, 2);
  assert.match(suppressed.stderr, /^batch\.ts:1: .*Remove the disable directive/mu);
  assert.match(suppressed.stderr, /^legacy\.ts:1: .*Remove the disable directive/mu);
  write("legacy.ts", "\n// oxlint-disable-next-line eslint/no-debugger\ndebugger;\n");
  commit("Move an existing suppression");
  assert.deepEqual(check(suppressions), { status: 0, stdout: "", stderr: "" });

  rmSync(path.join(repo, "untouched.ts"));
  commit("Delete a debt-bearing path");
  const deletion = check("HEAD^");
  assert.equal(deletion.status, 0, deletion.stderr);
  assert.match(deletion.stderr, /^untouched\.ts: .*Removed path had 1 base finding/u);
});

await test("ratchets an oversized file by line count", (t) => {
  const { repo, commit, write, check } = fixture(t);
  write("long.ts", "void 0;\n".repeat(350));
  const base = commit("Oversized file");
  write("long.ts", "void 0;\n".repeat(340));
  const improved = commit("Shrink the file by ten lines");
  assert.deepEqual(check(base, repo, "max-lines"), { status: 0, stdout: "", stderr: "" });

  write("long.ts", "void 0;\n".repeat(341));
  commit("Regrow the file");
  const regression = check(improved, repo, "max-lines");
  assert.equal(regression.status, 1, regression.stderr);
  assert.match(regression.stderr, /^long\.ts:341: .*Shorten the file to at most 340 lines/u);
});

await test("falls back to the default timeout for an overflowing override", async (t) => {
  const { root, repo, commit, write } = fixture(t);
  write("file.ts", "export {};\n");
  commit("Base");
  const { cpSync, mkdirSync } = await import("node:fs");
  const tools = path.join(root, "tools");
  cpSync(path.dirname(script), tools, { recursive: true });
  const bin = path.join(root, "node_modules/oxlint/bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, "oxlint"), "setInterval(() => {}, 1000);\n");
  const timers = path.join(root, "timers.cjs");
  const recorded = path.join(root, "timeouts.txt");
  writeFileSync(
    timers,
    `const fs = require("node:fs"); const original = global.setTimeout; global.setTimeout = (fn, ms, ...args) => { fs.appendFileSync(${JSON.stringify(recorded)}, String(ms) + "\\n"); return original(fn, ms === 10000 ? 50 : ms, ...args); };`,
  );
  const result = spawnSync(
    process.execPath,
    [path.join(tools, "ratchet.ts"), "--base", "HEAD", "--rule", "no-debugger"],
    {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...process.env,
        NODE_OPTIONS: `--require=${timers}`,
        SWARMREADY_OXLINT_TIMEOUT_MS: "3000000000",
      },
      timeout: 15_000,
    },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 2, result.stderr);
  assert.doesNotMatch(result.stderr, /TimeoutOverflowWarning/u);
  assert.match(result.stderr, /Oxlint timed out/u);
  const { readFileSync } = await import("node:fs");
  assert.ok(readFileSync(recorded, "utf8").split("\n").includes("10000"));
});

await test("bounds a stalled Oxlint process group and cleans up on SIGTERM", async (t) => {
  if (process.platform === "win32") return;
  const { root, repo, commit, write } = fixture(t);
  write("file.ts", "export {};\n");
  commit("Base");
  const { cpSync, mkdirSync, readdirSync, watch, readFileSync } = await import("node:fs");
  const { spawn } = await import("node:child_process");
  const tools = path.join(root, "tools");
  cpSync(path.dirname(script), tools, { recursive: true });
  const bin = path.join(root, "node_modules/oxlint/bin");
  mkdirSync(bin, { recursive: true });
  const pidFile = path.join(root, "child.pid");
  writeFileSync(
    path.join(bin, "oxlint"),
    `const { spawn } = require('node:child_process'); const fs = require('node:fs'); const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {stdio:'ignore'}); fs.writeFileSync(${JSON.stringify(pidFile)} + ".tmp", JSON.stringify([process.pid, child.pid])); fs.renameSync(${JSON.stringify(pidFile)} + ".tmp", ${JSON.stringify(pidFile)}); setInterval(() => {}, 1000);`,
  );
  const tmp = path.join(root, "tmp");
  mkdirSync(tmp);
  const run = () =>
    spawn(
      process.execPath,
      [path.join(tools, "ratchet.ts"), "--base", "HEAD", "--rule", "no-debugger"],
      {
        cwd: repo,
        env: { ...process.env, TMPDIR: tmp, SWARMREADY_OXLINT_TIMEOUT_MS: "300" },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
  const waitForPid = () =>
    new Promise<number[]>((resolve) => {
      const watcher = watch(root, (_event, filename) => {
        if (filename !== "child.pid") return;
        watcher.close();
        resolve(JSON.parse(readFileSync(pidFile, "utf8")) as number[]);
      });
    });
  const ready = waitForPid();
  const first = run();
  let stderr = "";
  first.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  const [stubPid, pid] = await ready;
  assert.ok(stubPid !== undefined && pid !== undefined);
  for (const processId of [stubPid, pid]) {
    assert.ok(
      Number.isInteger(processId) && processId >= 1 && processId <= 2147483647,
      `Invalid PID in child.pid: ${processId}`,
    );
  }
  const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve) => {
      const timeout = AbortSignal.timeout(15_000);
      const abort = () => {
        first.kill("SIGKILL");
        for (const processId of [stubPid, pid]) {
          try {
            process.kill(processId, "SIGKILL");
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
          }
        }
        resolve({ code: null, signal: "SIGKILL" });
      };
      timeout.addEventListener("abort", abort, { once: true });
      first.on("close", (code, signal) => {
        timeout.removeEventListener("abort", abort);
        resolve({ code, signal });
      });
    },
  );
  assert.equal(result.code, 2, stderr);
  assert.match(stderr, /^.*(?:timed out|timeout).*\.(?:.*)(?:rerun|retry).*\n$/iu);
  await assertStopped(pid);
  assert.deepEqual(readdirSync(tmp), []);
  rmSync(pidFile);
  const secondReady = waitForPid();
  const second = run();
  await secondReady;
  second.kill("SIGTERM");
  const signal = await new Promise<NodeJS.Signals | null>((resolve) =>
    second.on("close", (_code, value) => resolve(value)),
  );
  assert.equal(signal, "SIGTERM");
  assert.deepEqual(readdirSync(tmp), []);
});

await test("reports oversized Git blobs without reading them into Oxlint", (t) => {
  const { commit, write, check } = fixture(t);
  write("large.ts", "export {};\n");
  const base = commit("Base");
  write("large.ts", "x".repeat(40 * 1024 * 1024));
  commit("Large source");
  const result = check(base);
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /^large\.ts: .*skipped.*(?:size|MiB).*\n$/iu);
});

await test("checks multiple blob sizes across both snapshots", (t) => {
  const { commit, write, check } = fixture(t);
  write("large-before.ts", "x".repeat(9 * 1024 * 1024));
  write("large-after.ts", "export {};\n");
  write("normal.ts", "export {};\n");
  const base = commit("Base");
  write("large-before.ts", "export {};\n");
  write("large-after.ts", "y".repeat(9 * 1024 * 1024));
  write("normal.ts", "debugger;\n");
  commit("Change sources");
  const result = check(base);
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /^large-before\.ts: .*skipped/mu);
  assert.match(result.stderr, /^large-after\.ts: .*skipped/mu);
  assert.equal(result.stderr.trimEnd().split("\n").length, 2);
});
