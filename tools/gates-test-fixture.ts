import assert from "node:assert/strict";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { runCommandAsync } from "./git.ts";

export async function gateFixture(t: TestContext, fixtureRoot: string): Promise<string> {
  const cwd = await mkdtemp(path.join(fixtureRoot, "fixture-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  assert.equal((await runCommandAsync("git", ["init", "--quiet"], cwd)).status, 0);
  await Promise.all(
    ["gates.ts", "git.ts", "diagnostic.ts", "gates-reporter.ts"].map((file) =>
      copyFile(new URL(`./${file}`, import.meta.url), path.join(cwd, file)),
    ),
  );
  return cwd;
}

export async function processFixture(t: TestContext, fixtureRoot: string): Promise<string> {
  const cwd = await gateFixture(t, fixtureRoot);
  await writeFile(
    path.join(cwd, "fixture.js"),
    `import { spawn } from "node:child_process";
     import { renameSync, writeFileSync } from "node:fs";
     // Write then rename so pollers never read a truncated PID file.
     const writePid = (file, pid) => {
       writeFileSync(file + ".tmp", String(pid));
       renameSync(file + ".tmp", file);
     };
     const name = process.argv[2];
     if (process.env.GATE_TEST_IGNORE_TERM === "1") process.on("SIGTERM", () => {});
     if (name === "parent") {
       spawn(process.execPath, ["fixture.js", "grandchild"], { stdio: "inherit" });
     }
     if (name === "escape-parent" && process.env.GATE_TEST_ESCAPE === "1") {
       // On Linux, detached starts the child in a new session (setsid).
       const escaped = spawn(process.execPath, ["fixture.js", "escaped"], {
         detached: true, stdio: "inherit",
       });
       writePid("escaped.pid", escaped.pid);
       escaped.unref();
     }
     if (name !== "escaped") writePid(name + ".pid", process.pid);
     if (name !== "escape-parent" || process.env.GATE_TEST_EXIT !== "1") {
       setTimeout(() => {}, 60000);
     }`,
  );
  await writeFile(
    path.join(cwd, "package.json"),
    JSON.stringify({
      type: "module",
      scripts: {
        "format:check": "node fixture.js direct",
        lint: "node fixture.js parent",
        check: "node fixture.js escape-parent",
        test: "node -e ''",
      },
    }),
  );
  await warmPnpm(cwd);
  return cwd;
}

export async function warmPnpm(cwd: string): Promise<void> {
  const result = await runCommandAsync("pnpm", ["--silent", "run", "test"], cwd);
  assert.equal(result.status, 0, `Fixture pnpm warmup failed: ${result.stdout}${result.stderr}`);
}

export async function fixturePid(cwd: string, name: string): Promise<number | undefined> {
  try {
    const pid = Number(await readFile(path.join(cwd, `${name}.pid`), "utf8"));
    assert.ok(
      Number.isInteger(pid) && pid >= 1 && pid <= 2147483647,
      `Invalid PID in ${name}.pid: ${pid}`,
    );
    return pid;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

export async function assertStopped(pid: number): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    // A container's PID 1 may leave killed descendants as zombies.
    const status = await readFile(`/proc/${pid}/status`, "utf8").catch(() => "");
    if (/^State:\s+Z/mu.test(status)) return;
    try {
      process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
      throw error;
    }
    await delay(20);
  }
  assert.fail(`Fixture process ${pid} survived gate shutdown.`);
}
