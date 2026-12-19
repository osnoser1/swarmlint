import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  createEvidenceStore,
  isolateEvidenceEnv,
  loadEvidenceConfig,
  runEvidenceCli,
} from "./index.ts";

const refusal = "EVIDENCE_ROOT_OUTSIDE_BOUNDARY";
const runnerKeys = [
  "NODE_TEST_CONTEXT",
  "NODE_TEST_WORKER_ID",
  "VITEST",
  "JEST_WORKER_ID",
  "NODE_ENV",
  "BUN_ENV",
  "BUN_TEST",
] as const;

function clearRunnerEnv(target: NodeJS.ProcessEnv): void {
  for (const key of runnerKeys) delete target[key];
}

function tree(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).sort((left, right) =>
    left.localeCompare(right),
  );
}

void test("the evidence boundary refuses every outside root before any write", async (t) => {
  const project = mkdtempSync(join(tmpdir(), "evidence-boundary-"));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const boundary = join(project, "allowed");
  const outside = join(project, "outside");
  const config = join(project, "config.json");
  const home = join(project, "home");
  const fallback = join(
    home,
    process.platform === "darwin" ? "Library/Application Support" : ".local/state",
    "agent-evidence",
  );
  mkdirSync(boundary);
  mkdirSync(outside);
  mkdirSync(home);
  const link = join(boundary, "link");
  symlinkSync(outside, link);

  const configured = join(outside, "config-root");
  const rows = [
    ["environment", join(outside, "env-root"), join(outside, "env-root")],
    ["config", undefined, configured],
    ["HOME fallback", undefined, fallback],
    ["symlinked ancestor", join(link, "missing", "store"), join(outside, "missing", "store")],
    ["parent escape", boundary + "/../outside/escaped", join(outside, "escaped")],
  ] as const;

  const env = process.env;
  t.after(() => {
    process.env = env;
  });
  for (const [name, explicitRoot, refusedRoot] of rows) {
    await t.test(name, async () => {
      process.env = {
        ...env,
        HOME: home,
        XDG_CONFIG_HOME: join(project, "config"),
        AGENT_EVIDENCE_CONFIG: config,
        AGENT_EVIDENCE_ROOT_WITHIN: boundary,
      };
      delete process.env.XDG_STATE_HOME;
      delete process.env.AGENT_EVIDENCE_ROOT;
      if (explicitRoot !== undefined) process.env.AGENT_EVIDENCE_ROOT = explicitRoot;
      writeFileSync(
        config,
        JSON.stringify({
          schemaVersion: 1,
          ...(name === "config" ? { root: configured } : {}),
        }),
        { mode: 0o600 },
      );

      const before = readdirSync(project, { recursive: true, encoding: "utf8" }).sort(
        (left, right) => left.localeCompare(right),
      );
      assert.throws(() => createEvidenceStore(), { code: refusal });
      for (const args of [
        ["list", "--repo", "sample/project"],
        ["prune", "--print-schedule", "cron"],
        ["put", "--repo", "sample/project", "unused.txt", "--producer", "test"],
      ]) {
        const result = await runEvidenceCli(args);
        assert.equal(result.exitCode, 1);
        assert.equal(result.envelope.error?.code, refusal);
        assert.ok(result.envelope.error.message.includes(boundary));
        assert.ok(
          result.envelope.error.message.includes(
            name === "symlinked ancestor" ? explicitRoot : refusedRoot,
          ),
        );
        assert.ok(result.envelope.error.nextAction.includes("AGENT_EVIDENCE_ROOT="));
        assert.ok(result.envelope.error.nextAction.includes(boundary + "/"));
      }
      assert.equal(existsSync(refusedRoot), false);
      assert.deepEqual(
        readdirSync(project, { recursive: true, encoding: "utf8" }).sort((left, right) =>
          left.localeCompare(right),
        ),
        before,
      );
    });
  }

  process.env.AGENT_EVIDENCE_ROOT = join(boundary, "new", "store");
  createEvidenceStore();
  assert.ok(existsSync(process.env.AGENT_EVIDENCE_ROOT));
  delete process.env.AGENT_EVIDENCE_ROOT_WITHIN;
  process.env.AGENT_EVIDENCE_ROOT = join(outside, "unbounded");
  createEvidenceStore();
  assert.ok(existsSync(process.env.AGENT_EVIDENCE_ROOT));
});

void test("under a test runner without a boundary, configured and default HOME roots are refused before any read or write", async (t) => {
  const project = mkdtempSync(join(tmpdir(), "evidence-runner-guard-"));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const home = join(project, "home");
  const xdgConfig = join(project, "xdg-config");
  const xdgState = join(project, "xdg-state");
  const configured = join(project, "real-store");
  const explicitConfig = join(project, "explicit-config.json");
  mkdirSync(home, { mode: 0o700 });
  mkdirSync(xdgState, { mode: 0o700 });
  mkdirSync(join(xdgConfig, "agent-evidence"), { recursive: true, mode: 0o700 });
  writeFileSync(
    join(xdgConfig, "agent-evidence", "config.json"),
    JSON.stringify({ schemaVersion: 1, root: configured }),
    { mode: 0o600 },
  );
  writeFileSync(explicitConfig, JSON.stringify({ schemaVersion: 1, root: configured }), {
    mode: 0o600,
  });

  const savedEnv = process.env;
  t.after(() => {
    process.env = savedEnv;
  });

  const digest = "a".repeat(64);
  const runners: ReadonlyArray<readonly [string, Record<string, string>]> = [
    ["NODE_TEST_CONTEXT", { NODE_TEST_CONTEXT: "child" }],
    ["NODE_TEST_WORKER_ID", { NODE_TEST_WORKER_ID: "1" }],
    ["VITEST", { VITEST: "true" }],
    ["JEST_WORKER_ID", { JEST_WORKER_ID: "1" }],
    ["Bun / NODE_ENV=test", { NODE_ENV: "test" }],
    ["BUN_ENV=test", { BUN_ENV: "test" }],
    ["BUN_TEST", { BUN_TEST: "1" }],
  ];

  for (const [label, runnerEnv] of runners) {
    await t.test("refuses configured root with only XDG_STATE_HOME under " + label, async () => {
      process.env = {
        ...savedEnv,
        HOME: home,
        XDG_CONFIG_HOME: xdgConfig,
        XDG_STATE_HOME: xdgState,
      };
      clearRunnerEnv(process.env);
      Object.assign(process.env, runnerEnv);
      delete process.env.AGENT_EVIDENCE_ROOT;
      delete process.env.AGENT_EVIDENCE_ROOT_WITHIN;
      delete process.env.AGENT_EVIDENCE_CONFIG;
      delete process.env.AGENT_EVIDENCE_ALLOW_UNBOUNDED_IN_TESTS;

      const before = tree(project);
      assert.throws(() => createEvidenceStore(), { code: refusal });
      assert.throws(() => createEvidenceStore(loadEvidenceConfig()), { code: refusal });

      for (const args of [
        ["list", "--repo", "test/evidence", "--source-digest", digest],
        ["list", "--repo", "test/fixture"],
        ["put", "--repo", "test/evidence", "unused.txt", "--producer", "test"],
        ["prune", "--print-schedule", "cron"],
      ]) {
        const result = await runEvidenceCli(args);
        assert.equal(result.exitCode, 1, args.join(" "));
        assert.equal(result.envelope.error?.code, refusal, args.join(" "));
        assert.ok(!result.envelope.error.message.includes("\n"));
        assert.ok(!result.envelope.error.nextAction.includes("\n"));
        assert.ok(result.envelope.error.message.includes(configured));
        assert.ok(result.envelope.error.nextAction.includes("AGENT_EVIDENCE_ROOT_WITHIN"));
        assert.ok(result.envelope.error.nextAction.includes("AGENT_EVIDENCE_ROOT"));
      }
      assert.equal(existsSync(configured), false);
      assert.deepEqual(tree(project), before);
    });
  }

  await t.test(
    "refuses configured root from HOME/.config, AGENT_EVIDENCE_CONFIG and config.d fragment",
    () => {
      const homeConfigDir = join(home, ".config", "agent-evidence");
      mkdirSync(homeConfigDir, { recursive: true, mode: 0o700 });
      writeFileSync(
        join(homeConfigDir, "config.json"),
        JSON.stringify({ schemaVersion: 1, root: configured }),
        { mode: 0o600 },
      );
      process.env = {
        ...savedEnv,
        HOME: home,
        XDG_STATE_HOME: xdgState,
        NODE_TEST_CONTEXT: "child",
      };
      delete process.env.XDG_CONFIG_HOME;
      delete process.env.AGENT_EVIDENCE_CONFIG;
      delete process.env.AGENT_EVIDENCE_ROOT;
      delete process.env.AGENT_EVIDENCE_ROOT_WITHIN;
      delete process.env.AGENT_EVIDENCE_ALLOW_UNBOUNDED_IN_TESTS;
      assert.throws(() => createEvidenceStore(), { code: refusal });
      rmSync(join(home, ".config"), { recursive: true, force: true });

      process.env = {
        ...savedEnv,
        HOME: home,
        XDG_STATE_HOME: xdgState,
        AGENT_EVIDENCE_CONFIG: explicitConfig,
        NODE_TEST_CONTEXT: "child",
      };
      delete process.env.AGENT_EVIDENCE_ROOT;
      delete process.env.AGENT_EVIDENCE_ROOT_WITHIN;
      delete process.env.AGENT_EVIDENCE_ALLOW_UNBOUNDED_IN_TESTS;
      assert.throws(() => createEvidenceStore(), { code: refusal });

      const fragmentDir = join(project, "frag-config", "agent-evidence", "config.d");
      mkdirSync(fragmentDir, { recursive: true, mode: 0o700 });
      writeFileSync(
        join(fragmentDir, "10-root.json"),
        JSON.stringify({ schemaVersion: 1, root: configured }),
        { mode: 0o600 },
      );
      delete process.env.AGENT_EVIDENCE_CONFIG;
      process.env.XDG_CONFIG_HOME = join(project, "frag-config");
      assert.throws(() => createEvidenceStore(), { code: refusal });
      assert.equal(existsSync(configured), false);
    },
  );

  await t.test("refuses unbounded OS default under HOME on read and write paths", async () => {
    const emptyConfig = join(project, "empty-config");
    mkdirSync(emptyConfig, { mode: 0o700 });
    process.env = {
      ...savedEnv,
      HOME: home,
      XDG_CONFIG_HOME: emptyConfig,
      NODE_TEST_CONTEXT: "child",
    };
    clearRunnerEnv(process.env);
    process.env.NODE_TEST_CONTEXT = "child";
    delete process.env.XDG_STATE_HOME;
    delete process.env.AGENT_EVIDENCE_ROOT;
    delete process.env.AGENT_EVIDENCE_ROOT_WITHIN;
    delete process.env.AGENT_EVIDENCE_CONFIG;
    delete process.env.AGENT_EVIDENCE_ALLOW_UNBOUNDED_IN_TESTS;

    const before = tree(home);
    assert.throws(() => createEvidenceStore(), { code: refusal });
    const list = await runEvidenceCli([
      "list",
      "--repo",
      "test/evidence",
      "--source-digest",
      digest,
    ]);
    assert.equal(list.exitCode, 1);
    assert.equal(list.envelope.error?.code, refusal);
    assert.ok(list.envelope.error.nextAction.includes("AGENT_EVIDENCE_ROOT_WITHIN"));
    assert.ok(list.envelope.error.nextAction.includes("AGENT_EVIDENCE_ROOT"));
    assert.deepEqual(tree(home), before);
  });

  await t.test(
    "preserves config root provenance across object spread without false-refusing overridden root",
    async () => {
      const spreadConfigDir = join(project, "spread-xdg-config");
      mkdirSync(join(spreadConfigDir, "agent-evidence"), { recursive: true, mode: 0o700 });
      const spreadConfigured = join(project, "spread-configured");
      writeFileSync(
        join(spreadConfigDir, "agent-evidence", "config.json"),
        JSON.stringify({ schemaVersion: 1, root: spreadConfigured }),
        { mode: 0o600 },
      );

      process.env = {
        ...savedEnv,
        HOME: home,
        XDG_CONFIG_HOME: spreadConfigDir,
        XDG_STATE_HOME: xdgState,
      };
      clearRunnerEnv(process.env);
      process.env.NODE_TEST_CONTEXT = "child";
      delete process.env.AGENT_EVIDENCE_ROOT;
      delete process.env.AGENT_EVIDENCE_ROOT_WITHIN;
      delete process.env.AGENT_EVIDENCE_CONFIG;
      delete process.env.AGENT_EVIDENCE_ALLOW_UNBOUNDED_IN_TESTS;

      const loaded = loadEvidenceConfig();
      const spread = { ...loaded, quotas: { diskHeadroomBytes: 0 } };
      assert.throws(() => createEvidenceStore(spread), { code: refusal });
      assert.equal(existsSync(spreadConfigured), false);

      const sched = await runEvidenceCli(["prune", "--print-schedule", "cron"], {
        config: { ...loaded },
      });
      assert.equal(sched.exitCode, 1);
      assert.equal(sched.envelope.error?.code, refusal);
      assert.equal(existsSync(spreadConfigured), false);

      const overrideSpread = join(project, "spread-override-store");
      createEvidenceStore({ ...loaded, root: overrideSpread });
      assert.ok(existsSync(overrideSpread));

      const mutated = loadEvidenceConfig();
      const overrideMutated = join(project, "mutated-override-store");
      mutated.root = overrideMutated;
      createEvidenceStore(mutated);
      assert.ok(existsSync(overrideMutated));
      assert.equal(existsSync(spreadConfigured), false);
    },
  );

  await t.test(
    "allows XDG_STATE_HOME without config root, programmatic root, boundary, escape hatch, and non-runner env",
    async () => {
      const emptyConfig = join(project, "empty-config-allow");
      mkdirSync(emptyConfig, { mode: 0o700 });

      // 1. XDG_STATE_HOME with no user config root is allowed.
      process.env = {
        ...savedEnv,
        HOME: home,
        XDG_CONFIG_HOME: emptyConfig,
        XDG_STATE_HOME: xdgState,
      };
      clearRunnerEnv(process.env);
      process.env.NODE_TEST_CONTEXT = "child";
      delete process.env.AGENT_EVIDENCE_ROOT;
      delete process.env.AGENT_EVIDENCE_ROOT_WITHIN;
      delete process.env.AGENT_EVIDENCE_CONFIG;
      delete process.env.AGENT_EVIDENCE_ALLOW_UNBOUNDED_IN_TESTS;
      createEvidenceStore();
      assert.ok(existsSync(join(xdgState, "agent-evidence")));

      // 2. Programmatic root in options is allowed even when user config has a root.
      process.env.XDG_CONFIG_HOME = xdgConfig;
      const programmatic = join(project, "programmatic-store");
      createEvidenceStore({ root: programmatic });
      assert.ok(existsSync(programmatic));

      // 3. AGENT_EVIDENCE_ALLOW_UNBOUNDED_IN_TESTS="0" still refuses, "1" allows configured root.
      process.env.AGENT_EVIDENCE_ALLOW_UNBOUNDED_IN_TESTS = "0";
      assert.throws(() => createEvidenceStore(), { code: refusal });
      process.env.AGENT_EVIDENCE_ALLOW_UNBOUNDED_IN_TESTS = "1";
      createEvidenceStore();
      assert.ok(existsSync(configured));

      // 4. With AGENT_EVIDENCE_ROOT_WITHIN set to contain configured, allowed without escape hatch.
      delete process.env.AGENT_EVIDENCE_ALLOW_UNBOUNDED_IN_TESTS;
      process.env.AGENT_EVIDENCE_ROOT_WITHIN = project;
      const bounded = await runEvidenceCli([
        "list",
        "--repo",
        "test/evidence",
        "--source-digest",
        digest,
      ]);
      assert.equal(bounded.exitCode, 0);

      // 5. Outside any test runner, configured root and HOME default are allowed without boundary.
      clearRunnerEnv(process.env);
      delete process.env.AGENT_EVIDENCE_ROOT_WITHIN;
      const nonRunnerConfigured = join(project, "non-runner-configured");
      writeFileSync(
        join(xdgConfig, "agent-evidence", "config.json"),
        JSON.stringify({ schemaVersion: 1, root: nonRunnerConfigured }),
        { mode: 0o600 },
      );
      createEvidenceStore();
      assert.ok(existsSync(nonRunnerConfigured));

      process.env.XDG_CONFIG_HOME = emptyConfig;
      delete process.env.XDG_STATE_HOME;
      createEvidenceStore();
      const fallback = join(
        home,
        process.platform === "darwin" ? "Library/Application Support" : ".local/state",
        "agent-evidence",
      );
      assert.ok(existsSync(fallback));
    },
  );
});

void test("isolateEvidenceEnv confines store, boundary, and XDG directories to one temp dir and restores env", async (t) => {
  const project = mkdtempSync(join(tmpdir(), "evidence-isolate-helper-"));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const hostStore = join(project, "host-store");
  const hostConfig = join(project, "host-config.json");
  writeFileSync(hostConfig, JSON.stringify({ schemaVersion: 1, root: hostStore }), { mode: 0o600 });

  const savedEnv = process.env;
  t.after(() => {
    process.env = savedEnv;
  });
  process.env = {
    ...savedEnv,
    HOME: project,
    AGENT_EVIDENCE_CONFIG: hostConfig,
    NODE_TEST_CONTEXT: "child",
  };
  delete process.env.AGENT_EVIDENCE_ROOT;
  delete process.env.AGENT_EVIDENCE_ROOT_WITHIN;
  delete process.env.XDG_STATE_HOME;
  delete process.env.XDG_CONFIG_HOME;

  // Before isolation, host config root is refused under the test runner.
  assert.throws(() => createEvidenceStore(), { code: refusal });

  const isolated = isolateEvidenceEnv();
  t.after(() => isolated.cleanup());

  assert.equal(isolated.env.AGENT_EVIDENCE_ROOT_WITHIN, isolated.dir);
  assert.equal(isolated.env.AGENT_EVIDENCE_ROOT, isolated.root);
  for (const key of [
    "AGENT_EVIDENCE_ROOT",
    "AGENT_EVIDENCE_ROOT_WITHIN",
    "XDG_STATE_HOME",
    "XDG_CONFIG_HOME",
  ] as const) {
    const value = isolated.env[key];
    assert.ok(value === isolated.dir || value.startsWith(isolated.dir + "/"), key);
    assert.equal(process.env[key], value, key);
  }
  assert.equal(process.env.AGENT_EVIDENCE_CONFIG, "");

  // Store creation and read-only CLI commands succeed inside the isolated temp dir.
  const digest = "b".repeat(64);
  const result = await runEvidenceCli([
    "list",
    "--repo",
    "test/evidence",
    "--source-digest",
    digest,
  ]);
  assert.equal(result.exitCode, 0);
  assert.ok(existsSync(isolated.root));
  assert.equal(existsSync(hostStore), false);

  // cleanup restores prior env and removes the created temp dir, and is idempotent.
  const createdDir = isolated.dir;
  isolated.cleanup();
  isolated.cleanup();
  assert.equal(existsSync(createdDir), false);
  assert.equal(process.env.AGENT_EVIDENCE_CONFIG, hostConfig);
  assert.equal(process.env.AGENT_EVIDENCE_ROOT, undefined);
  assert.equal(process.env.AGENT_EVIDENCE_ROOT_WITHIN, undefined);
  assert.equal(process.env.XDG_STATE_HOME, undefined);
  assert.equal(process.env.XDG_CONFIG_HOME, undefined);

  // Explicit dir with apply: false does not mutate process.env and cleanup keeps the caller's dir.
  const callerDir = join(project, "caller-dir");
  mkdirSync(callerDir, { mode: 0o700 });
  const passive = isolateEvidenceEnv({ dir: callerDir, apply: false });
  assert.equal(process.env.AGENT_EVIDENCE_ROOT, undefined);
  assert.equal(process.env.AGENT_EVIDENCE_CONFIG, hostConfig);
  assert.equal(passive.env.AGENT_EVIDENCE_ROOT_WITHIN, passive.dir);
  assert.ok(passive.env.AGENT_EVIDENCE_ROOT.startsWith(passive.dir + "/"));
  assert.ok(passive.env.XDG_STATE_HOME.startsWith(passive.dir + "/"));
  assert.ok(passive.env.XDG_CONFIG_HOME.startsWith(passive.dir + "/"));
  passive.cleanup();
  assert.ok(existsSync(callerDir));
});
