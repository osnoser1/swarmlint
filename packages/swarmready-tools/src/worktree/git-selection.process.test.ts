import assert from "node:assert/strict";
import type { AsyncLocalStorage } from "node:async_hooks";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { execFileSync } from "../test/worktree-process.ts";
import type { Context, Gate, Pass } from "./gate.ts";
import { gates } from "./gates.generated.ts";
import { gate as edits } from "./gates/edits.ts";
import { gate as identity } from "./gates/git-identity.ts";
import {
  gitProgram,
  programPath,
  requireProgram,
  resolveProgram,
  shellProgram,
  withGitSelection,
  type ResolvedProgram,
} from "./git-program.ts";
import { inspectGit } from "./git.ts";
import { gateVerdicts, inventory } from "./inventory.ts";

const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
function fixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "git-selection-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const topic = join(root, "topic");
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=fixture@localhost", ...args], {
      cwd: root,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
  git("init", "-q", "-b", "main", repo);
  git("-C", repo, "commit", "-q", "--allow-empty", "-m", "base");
  git("-C", repo, "worktree", "add", "-q", "-b", "topic", topic);
  return { repo, topic, options: { repo, cwd: repo, refs: [], patterns: [] } };
}

// Only the identity and edit gates run. Both pass on a clean checkout, so a
// verdict other than pass comes from the Git handle alone.
const original = new Map<Gate, Gate["check"]>(gates.map((gate) => [gate, gate.check.bind(gate)]));
function isolate(t: TestContext) {
  for (const gate of gates)
    if (gate !== identity && gate !== edits) t.mock.method(gate, "check", () => undefined);
}

// The callback runs once, inside the inventory pass, before the edit gate.
async function capture(
  t: TestContext,
  f: ReturnType<typeof fixture>,
  during: (context: Context) => Promise<void> = async () => {},
) {
  isolate(t);
  const check = original.get(edits);
  assert.ok(check);
  let captured: Context | undefined;
  const spy = t.mock.method(edits, "check", async (context: Context, pass: Pass) => {
    if (context.target === f.topic && captured === undefined) {
      captured = context;
      await during(context);
    }
    return check(context, pass);
  });
  const rows = await inventory(f.options);
  spy.mock.restore();
  assert.ok(captured);
  return { context: captured, rows };
}

function rebind(context: Context): Context {
  const fresh: Context = { ...context, program: gitProgram() };
  fresh.git = (cwd, args, ceiling) => inspectGit(requireProgram(fresh.program), cwd, args, ceiling);
  return fresh;
}

const kept = (context: Context) => ({
  verdict: "keep",
  reason: "inspection-incomplete",
  next: context.retry,
});

// The identity gate is the first to run Git. It keeps the checkout with its own reason.
const stale = (context: Context) => ({
  verdict: "keep",
  reason: "unreadable-git-identity",
  next: context.identityNext,
});

let stashed: ResolvedProgram | undefined;

void test("a Git handle stashed past its pass is rejected and the checkout is kept", async (t) => {
  const f = fixture(t);
  const { context } = await capture(t, f);
  await withGitSelection(() => {
    stashed = gitProgram();
  });
  const handle = requireProgram(stashed);
  assert.throws(() => programPath(handle), /current inventory pass/u);
  await assert.rejects(inspectGit(handle, f.repo, ["--version"]), /current inventory pass/u);
  assert.throws(() => programPath(requireProgram(context.program)), /current inventory pass/u);
  // A store built around the stale handle is not its pass.
  const shared = (globalThis as Record<symbol, AsyncLocalStorage<object> | undefined>)[
    Symbol.for("@swarm-ax/swarmready-tools/worktree/git-selection")
  ];
  assert.ok(shared);
  assert.throws(
    () => shared.run({ program: handle }, () => programPath(handle)),
    /current inventory pass/u,
  );
  assert.deepEqual((await gateVerdicts([context])).get(context), stale(context));
  // The same checkout passes with the handle of the running pass.
  const live = await withGitSelection(async () => {
    const fresh = rebind(context);
    return (await gateVerdicts([fresh])).get(fresh);
  });
  assert.deepEqual(live, { verdict: "pass" });
});

void test("a Git handle from a concurrent pass is rejected and the checkout is kept", async (t) => {
  const f = fixture(t);
  let ready = () => {};
  const started = new Promise<void>((resolve) => (ready = resolve));
  let give = (_job: () => Promise<unknown>) => {};
  const job = new Promise<() => Promise<unknown>>((resolve) => (give = resolve));
  let foreign: ResolvedProgram | undefined;
  const other = withGitSelection(async () => {
    foreign = gitProgram();
    ready();
    return (await job)();
  });
  await started;
  let decision: unknown;
  const { context } = await capture(t, f, async (context) => {
    const own = requireProgram(gitProgram());
    const handle = requireProgram(foreign);
    assert.notEqual(handle, own);
    assert.throws(() => programPath(handle), /current inventory pass/u);
    await assert.rejects(inspectGit(handle, f.topic, ["--version"]), /current inventory pass/u);
    // The other pass checks this pass's context while both are open.
    give(async () => {
      assert.throws(() => programPath(own), /current inventory pass/u);
      return (await gateVerdicts([context])).get(context);
    });
    decision = await other;
    assert.equal(programPath(own), programPath(handle));
  });
  assert.deepEqual(decision, stale(context));
});

void test("a detached continuation of a finished pass cannot launch Git", async () => {
  let late: Promise<Buffer> | undefined;
  let fire = () => {};
  const timer = new Promise<void>((resolve) => (fire = resolve));
  await withGitSelection(() => {
    const program = requireProgram(gitProgram());
    late = timer.then(() => inspectGit(program, "/", ["--version"]));
  });
  fire();
  assert.ok(late);
  await assert.rejects(late, /current inventory pass/u);
});

void test("nested Git selection is rejected", async () => {
  await assert.rejects(
    withGitSelection(() => withGitSelection(() => "nested")),
    /one Git selection per pass/u,
  );
  await assert.rejects(
    withGitSelection(() => inventory({ repo: "/", cwd: "/", refs: [], patterns: [] })),
    /one Git selection per pass/u,
  );
  // A rejected nesting leaves no selection behind.
  assert.equal(gitProgram(), undefined);
  assert.equal(await withGitSelection(() => "next"), "next");
});

void test("a nested selection inside a gate is kept", async (t) => {
  const f = fixture(t);
  const { context } = await capture(t, f);
  t.mock.method(edits, "check", () => withGitSelection(() => undefined));
  const decision = await withGitSelection(async () => {
    const fresh = rebind(context);
    return (await gateVerdicts([fresh])).get(fresh);
  });
  assert.deepEqual(decision, kept(context));
});

void test("other resolver-issued programs outlive the pass", async () => {
  const shell = await withGitSelection(() => shellProgram());
  assert.equal(programPath(shell), "/bin/sh");
  const tool = requireProgram(await withGitSelection(() => resolveProgram("env", "/usr/bin:/bin")));
  assert.match(programPath(tool), /\/env$/u);
});

void test("a healthy repository keeps its inventory rows", async (t) => {
  const f = fixture(t);
  const head = execFileSync("git", ["-C", f.repo, "rev-parse", "HEAD"], { env }).toString().trim();
  isolate(t);
  const row = (id: string, path: string, reason: string, next: string) => ({
    id,
    path,
    head,
    branch: id === "repo" ? "main" : id,
    ownership: "unknown",
    verdict: "keep",
    reason,
    next,
  });
  assert.equal(
    JSON.stringify(await inventory(f.options)),
    JSON.stringify([
      row(
        "repo",
        f.repo,
        "unreadable-git-identity",
        "git -C " + f.repo + " rev-parse --absolute-git-dir",
      ),
      row("topic", f.topic, "inspection-incomplete", "swarmready worktree contract --json"),
    ]),
  );
});
