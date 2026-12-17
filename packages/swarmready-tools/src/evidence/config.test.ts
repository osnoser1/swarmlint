import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { ToolError } from "../shared/index.ts";
import { createEvidenceStore, loadEvidenceConfig } from "./index.ts";
import { resolverSettings } from "./retention.ts";
import { settings } from "./settings.ts";

const key = "github.com/example/project";
function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "config-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const base = join(home, "custom.json");
  const dir = join(home, "config.d");
  const root = join(home, "store");
  process.env.HOME = home;
  process.env.AGENT_EVIDENCE_CONFIG = base;
  process.env.AGENT_EVIDENCE_NO_BACKGROUND_PRUNE = "1";
  delete process.env.AGENT_EVIDENCE_ROOT;
  return { home, base, dir, root };
}
function write(path: string, fields: object) {
  writeFileSync(path, JSON.stringify({ schemaVersion: 1, ...fields }), { mode: 0o600 });
}
function invalid(file: string, path: string) {
  assert.throws(
    () => createEvidenceStore(),
    (error: unknown) => {
      assert.ok(error instanceof ToolError);
      assert.equal(error.code, "EVIDENCE_CONFIG");
      assert.ok(error.message.includes(file), error.message);
      assert.ok(error.message.includes(path), error.message);
      assert.ok(error.nextAction.includes(file), error.nextAction);
      return true;
    },
  );
}
void test("missing files, empty environment variables and custom config directories", (t) => {
  const { home, base, dir } = fixture(t);
  assert.equal(loadEvidenceConfig().root, undefined);
  mkdirSync(dir);
  write(join(dir, "one.json"), { root: "fragment" });
  assert.equal(loadEvidenceConfig().root, "fragment");
  write(base, { verifyOnReuse: true });
  assert.equal(loadEvidenceConfig().verifyOnReuse, true);
  process.env.AGENT_EVIDENCE_CONFIG = "";
  for (const xdg of ["", join(home, "xdg")]) {
    process.env.XDG_CONFIG_HOME = xdg;
    const folder = join(xdg === "" ? join(home, ".config") : xdg, "agent-evidence");
    mkdirSync(folder, { recursive: true });
    write(join(folder, "config.json"), { root: folder });
    assert.equal(loadEvidenceConfig().root, folder);
  }
});
void test("merge by key, replace argv and actor lists, then apply options and root environment", (t) => {
  const { base, dir } = fixture(t);
  mkdirSync(dir);
  write(base, {
    root: "base",
    retention: { mergedDays: 2 },
    actorEnv: { sessionId: ["BASE"], agentRunId: ["RUN"] },
    changeRequestResolver: { mode: "command" },
    quotas: { repoHighBytes: 100 },
  });
  write(join(dir, "2.json"), {
    root: "two",
    actorEnv: { sessionId: ["SECOND"] },
    changeRequestResolver: { command: ["two", "arg"] },
    repos: { [key]: { changeRequestResolver: { timeoutMs: 100 } } },
  });
  write(join(dir, "10.json"), {
    root: "ten",
    retention: { closedDays: 3 },
    changeRequestResolver: { command: ["ten"], timeoutMs: 50 },
  });
  writeFileSync(join(dir, "ignored.txt"), "{");
  const config = loadEvidenceConfig();
  assert.equal(config.root, "two");
  assert.deepEqual(config.actorEnv, { sessionId: ["SECOND"], agentRunId: ["RUN"] });
  assert.deepEqual(config.changeRequestResolver, {
    mode: "command",
    command: ["two", "arg"],
    timeoutMs: 50,
  });
  const callback = async () => new Map();
  const options = {
    root: "options",
    actorEnv: { sessionId: [] },
    changeRequestResolver: callback,
    retention: { closedDays: 5 },
    repos: { [key]: { quotas: { repoHighBytes: 90 } } },
  };
  const merged = loadEvidenceConfig(options);
  assert.equal(merged.root, "options");
  assert.deepEqual(merged.actorEnv, { sessionId: [], agentRunId: ["RUN"] });
  assert.deepEqual(merged.retention, { mergedDays: 2, closedDays: 5 });
  assert.equal(settings(merged, key).quotas?.repoHighBytes, 90);
  const resolver = resolverSettings(
    merged.changeRequestResolver,
    undefined,
    merged.repos?.[key]?.changeRequestResolver,
  );
  assert.equal(resolver.callback, callback);
  assert.equal(resolver.timeoutMs, 100);
  process.env.AGENT_EVIDENCE_ROOT = "env";
  assert.equal(loadEvidenceConfig(options).root, "env");
});
void test("both fragment hostnames stay blocked at shared and repo scope", async (t) => {
  const { base, dir, root } = fixture(t);
  mkdirSync(dir);
  const rules = (name: string) => ({
    sensitivity: { blockedHostnames: [name + ".invalid"] },
    repos: {
      [key]: {
        sensitivity: { blockedHostnames: ["repo-" + name + ".invalid", name + ".invalid"] },
      },
    },
  });
  write(base, { ...rules("base"), root, quotas: { diskHeadroomBytes: 0 } });
  for (const name of ["a", "b"]) write(join(dir, name + ".json"), rules(name));
  const options = rules("option");
  const hosts = settings(loadEvidenceConfig(options), key).sensitivity?.blockedHostnames;
  assert.equal(hosts?.length, 8);
  const store = createEvidenceStore(options);
  const repo = store.openRepo(key);
  async function submit(name: string, selector = repo) {
    return selector.withDurableRun(
      { producer: "test", actor: { agentRunId: "worker" } },
      async ({ dir }) => {
        writeFileSync(join(dir, "file"), name);
      },
    );
  }
  for (const scope of ["", "repo-"])
    for (const name of ["a", "b", "base", "option"])
      await assert.rejects(submit(scope + name + ".INVALID."), {
        code: "EVIDENCE_RESTRICTED",
        ruleId: "config.hostname",
      });
  await submit("repo-a.invalid", store.openRepo("other/project"));
  await submit("sub.a.invalid");
});
void test("configuration adds path and streamed byte rules without disabling core checks", (t) => {
  const { base } = fixture(t);
  write(base, {
    sensitivity: {
      blockedPathGlobs: ["**/private?.*"],
      blockedDatabaseNames: ["CaseDB"],
      blockedContentPatterns: ["héllo[0-9]"],
    },
  });
  const { policy } = loadEvidenceConfig({
    sensitivityPolicy: {
      inspectPath() {},
      inspector() {
        return { update() {}, finish() {} };
      },
    },
  });
  assert.ok(policy);
  for (const path of [".env", "private1.log", "a/b/PRIVATE2.txt"])
    assert.equal(policy.inspectPath(path)?.ok, false);
  assert.notEqual(policy.inspectPath("private12.txt")?.ok, false);
  for (const text of ["CaseDB", "héllo1", "casedb", "CaseDB2"]) {
    const probe = policy.inspector("file");
    probe.update(Buffer.from(" ".repeat(16382) + text.slice(0, 2)));
    probe.update(Buffer.from(text.slice(2)));
    assert.equal(probe.finish()?.ok === false, text === "CaseDB" || text === "héllo1");
  }
});
void test("reject invalid content, partial merged settings and unsafe files with source paths", (t) => {
  const { base, dir } = fixture(t);
  mkdirSync(dir);
  writeFileSync(base, "{", { mode: 0o600 });
  invalid(base, "$");
  writeFileSync(base, "{}");
  invalid(base, "schemaVersion");
  write(base, { schemaVersion: 2 });
  invalid(base, "schemaVersion");
  write(base, { retention: { closedDays: 2 } });
  const file = join(dir, "bad.json");
  for (const [fields, path] of [
    [{ schemaVersion: 0 }, "schemaVersion"],
    [{ policy: {} }, "policy"],
    [{ verifyOnReuse: "yes" }, "verifyOnReuse"],
    [{ quotas: { strategy: "explicit" } }, "quotas.strategy"],
    [{ ephemeralRoot: "../escape" }, "ephemeralRoot"],
    [{ retention: { mergedDays: 0 } }, "retention.mergedDays"],
    [{ changeRequestResolver: { mode: "command", command: [] } }, "changeRequestResolver.command"],
    [{ sensitivity: { blockedContentPatterns: ["["] } }, "sensitivity.blockedContentPatterns"],
    [
      { repos: { [key]: { sensitivity: { blockedHostnames: [false] } } } },
      "repos." + key + ".sensitivity.blockedHostnames",
    ],
    [
      { repos: { [key]: { quotas: { repoLowBytes: 50, repoHighBytes: 20 } } } },
      "repos." + key + ".quotas.repoLowBytes",
    ],
  ] as const) {
    write(file, fields);
    invalid(file, path);
  }
  write(file, {});
  for (const mode of [0o620, 0o602]) {
    chmodSync(file, mode);
    invalid(file, "$");
  }
  rmSync(file);
  symlinkSync(base, file);
  invalid(file, "$");
});
