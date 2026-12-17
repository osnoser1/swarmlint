import assert from "node:assert/strict";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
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
  delete process.env.XDG_CONFIG_HOME;
  write(base, {});
  return { home, base, dir, root };
}
function folder(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
}
function write(path: string, fields: object) {
  writeFileSync(path, JSON.stringify({ schemaVersion: 1, ...fields }), { mode: 0o600 });
}
function refuse(file: string, key: string | undefined, problem: RegExp, action: RegExp) {
  assert.throws(
    () => createEvidenceStore(),
    (error: unknown) => {
      assert.ok(error instanceof ToolError);
      assert.equal(error.code, "EVIDENCE_CONFIG");
      const at = key === undefined ? ": " : " at " + JSON.stringify(key) + ": ";
      assert.ok(error.message.startsWith(JSON.stringify(file) + at), error.message);
      assert.match(error.message, problem);
      assert.match(error.nextAction, action);
      assert.ok(error.nextAction.includes(file), error.nextAction);
      assert.doesNotMatch(error.nextAction, /\bvi\b|printf|cp --|\s>>?\s/u);
      for (let i = 0; i < error.nextAction.length; i++) {
        const code = error.nextAction.charCodeAt(i);
        assert.ok(code >= 32 && code !== 127, "Control character in " + error.nextAction);
      }
      return true;
    },
  );
}
void test("an explicit missing config fails closed, and default paths may be absent", (t) => {
  const { home, base, dir } = fixture(t);
  rmSync(base);
  const fallback = join(home, ".config", "agent-evidence", "config.json");
  refuse(
    base,
    undefined,
    /AGENT_EVIDENCE_CONFIG names a missing file/u,
    new RegExp("ls -la -- " + home + "\\. To use the default path " + fallback + ", unset"),
  );
  process.env.AGENT_EVIDENCE_CONFIG = join(home, "absent", "config.json");
  refuse(
    join(home, "absent", "config.json"),
    undefined,
    /missing file/u,
    /^Set AGENT_EVIDENCE_CONFIG /u,
  );
  process.env.AGENT_EVIDENCE_CONFIG = base;
  write(base, { verifyOnReuse: true });
  folder(dir);
  write(join(dir, "one.json"), { ephemeralRoot: "fragment" });
  assert.equal(loadEvidenceConfig().ephemeralRoot, "fragment");
  assert.equal(loadEvidenceConfig().verifyOnReuse, true);
  process.env.AGENT_EVIDENCE_CONFIG = "";
  process.env.XDG_CONFIG_HOME = join(home, "nothing");
  assert.equal(loadEvidenceConfig().verifyOnReuse, undefined);
  for (const xdg of ["", join(home, "xdg")]) {
    process.env.XDG_CONFIG_HOME = xdg;
    const path = join(xdg === "" ? join(home, ".config") : xdg, "agent-evidence");
    folder(path);
    assert.equal(loadEvidenceConfig().root, undefined);
    write(join(path, "config.json"), { root: path });
    assert.equal(loadEvidenceConfig().root, path);
  }
});
void test("merge by key, replace argv and actor lists, then apply options and root environment", (t) => {
  const { home, base, dir } = fixture(t);
  folder(dir);
  write(base, {
    root: join(home, "base"),
    retention: { mergedDays: 2 },
    actorEnv: { sessionId: ["BASE"], agentRunId: ["RUN"] },
    changeRequestResolver: { mode: "command" },
    quotas: { repoHighBytes: 100 },
  });
  write(join(dir, "2.json"), {
    root: join(home, "two"),
    actorEnv: { sessionId: ["SECOND"] },
    changeRequestResolver: { command: ["two", "arg"] },
    repos: { [key]: { changeRequestResolver: { timeoutMs: 100 } } },
  });
  write(join(dir, "10.json"), {
    root: join(home, "ten"),
    retention: { closedDays: 3 },
    changeRequestResolver: { command: ["ten"], timeoutMs: 50 },
  });
  writeFileSync(join(dir, "ignored.txt"), "{");
  writeFileSync(join(dir, ".hidden.json"), "{");
  symlinkSync("user@host.1:1", join(dir, ".#2.json"));
  const config = loadEvidenceConfig();
  assert.equal(config.root, join(home, "two"));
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
  folder(dir);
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
void test("shorthand repo keys expand with the final defaultHost and their rules refuse writes", async (t) => {
  const { base, dir, root } = fixture(t);
  folder(dir);
  const blocked = (name: string) => ({ sensitivity: { blockedHostnames: [name] } });
  write(base, {
    root,
    quotas: { diskHeadroomBytes: 0 },
    repos: { "example/project": blocked("short.invalid"), [key]: blocked("long.invalid") },
  });
  write(join(dir, "host.json"), {
    defaultHost: "Git.Example.Invalid",
    repos: { "Example/Other": blocked("other.invalid") },
  });
  const config = loadEvidenceConfig({ repos: { "example/other": blocked("option.invalid") } });
  assert.deepEqual(Object.keys(config.repos ?? {}).sort(), [
    "git.example.invalid/example/other",
    "git.example.invalid/example/project",
    key,
  ]);
  assert.deepEqual(
    config.repos?.["git.example.invalid/example/other"]?.sensitivity?.blockedHostnames,
    ["other.invalid", "option.invalid"],
  );
  rmSync(join(dir, "host.json"));
  assert.deepEqual(loadEvidenceConfig().repos?.[key]?.sensitivity?.blockedHostnames, [
    "short.invalid",
    "long.invalid",
  ]);
  const repo = createEvidenceStore().openRepo("example/project");
  for (const name of ["short.invalid", "long.invalid"])
    await assert.rejects(
      repo.withDurableRun({ producer: "test", actor: { agentRunId: "worker" } }, async (run) => {
        writeFileSync(join(run.dir, "file"), "connect " + name + " now");
      }),
      { code: "EVIDENCE_RESTRICTED", ruleId: "config.hostname" },
    );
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
void test("reject invalid content and partial merged settings with the source file and key", (t) => {
  const { base, dir } = fixture(t);
  folder(dir);
  writeFileSync(base, '{\n  "schemaVersion": 1,\n}');
  refuse(
    base,
    undefined,
    /invalid JSON at line 3, column 1 \(Expected double-quoted/u,
    /at line 3, column 1 in /u,
  );
  writeFileSync(base, '{"schemaVersion": 1, "root": }');
  refuse(
    base,
    undefined,
    /invalid JSON \(Unexpected token '\}'\)\.$/u,
    /^Fix the JSON syntax in /u,
  );
  writeFileSync(base, '{"schemaVersion": 1');
  refuse(
    base,
    undefined,
    /line 1, column 20 \(Expected ',' or '\}' after property value\)/u,
    /column 20/u,
  );
  writeFileSync(base, "\n");
  refuse(base, undefined, /line 2, column 1 \(Unexpected end of input\)/u, /line 2, column 1/u);
  writeFileSync(base, '{"schemaVersion":1} x');
  refuse(
    base,
    undefined,
    /column 21 \(Unexpected non-whitespace character after JSON\)/u,
    /column 21/u,
  );
  writeFileSync(base, '\uFEFF{"schemaVersion":1,"verifyOnReuse":true}');
  assert.equal(loadEvidenceConfig().verifyOnReuse, true);
  writeFileSync(base, '{"schemaVersion":1,"quotas":{"a\\nb\\u001b[31m":1}}');
  refuse(
    base,
    "quotas.a\nb\u001b[31m",
    /unknown setting/u,
    /^Rename "quotas\.a\\nb\\u001b\[31m" in /u,
  );
  writeFileSync(base, "[]");
  refuse(base, undefined, /not a JSON object/u, /\{"schemaVersion":1\}/u);
  writeFileSync(base, "{}");
  refuse(base, "schemaVersion", /expected 1\./u, /^Set "schemaVersion" to 1 in /u);
  write(base, { schemaVersion: 2 });
  refuse(base, "schemaVersion", /expected 1\./u, /schemaVersion/u);
  write(base, { retention: { closedDays: 2 } });
  const file = join(dir, "bad.json");
  for (const [fields, path, action] of [
    [{ schemaVersion: 0 }, "schemaVersion", /to 1 in/u],
    [{ policy: {} }, "policy", /one of: .*sensitivity/u],
    [{ quotas: { repoHighByte: 1 } }, "quotas.repoHighByte", /one of: .*repoHighBytes/u],
    [{ verifyOnReuse: "yes" }, "verifyOnReuse", /to true or false in/u],
    [{ root: "relative" }, "root", /absolute path/u],
    [{ quotas: { strategy: "explicit" } }, "quotas.strategy", /host-derived/u],
    [{ ephemeralRoot: "../escape" }, "ephemeralRoot", /relative path/u],
    [{ retention: { mergedDays: 0 } }, "retention.mergedDays", /positive integer/u],
    [
      { changeRequestResolver: { mode: "command", command: [] } },
      "changeRequestResolver.command",
      /executable/u,
    ],
    [
      { sensitivity: { blockedContentPatterns: ["["] } },
      "sensitivity.blockedContentPatterns",
      /regular expression/u,
    ],
    [{ repos: { "a b": {} } }, "repos.a b", /owner\/repo/u],
    [
      { repos: { "example/project": { sensitivity: { blockedHostnames: [false] } } } },
      "repos.example/project.sensitivity.blockedHostnames",
      /hostnames/u,
    ],
    [
      { repos: { "example/project": { quotas: { repoLowBytes: 50, repoHighBytes: 20 } } } },
      "repos.example/project.quotas.repoLowBytes",
      /repoLowBytes <= repoSoftBytes <= repoHighBytes/u,
    ],
  ] as const) {
    write(file, fields);
    refuse(file, path, /expected|unknown|invalid|need|order/u, action);
  }
  rmSync(file);
  assert.equal(loadEvidenceConfig({ root: "relative" }).root, "relative");
});
void test("refuse unsafe files and directories, links and oversized files with a cause", (t) => {
  const { home, base, dir } = fixture(t);
  folder(dir);
  const file = join(dir, "bad.json");
  write(file, {});
  for (const mode of [0o620, 0o602]) {
    chmodSync(file, mode);
    refuse(file, undefined, /writable by group or others/u, /^chmod go-w -- /u);
  }
  rmSync(file);
  symlinkSync(base, file);
  refuse(file, undefined, /is a symbolic link/u, /\.json\.link, then review it/u);
  rmSync(file);
  writeFileSync(file, "", { mode: 0o600 });
  truncateSync(file, 1048577);
  refuse(file, undefined, /larger than 1 MiB/u, /split it into config.d/u);
  rmSync(file);
  writeFileSync(file, "{}", { mode: 0o200 });
  if (process.getuid?.() !== 0) refuse(file, undefined, /not readable/u, /^chmod u\+r -- /u);
  rmSync(file);
  mkdirSync(file);
  refuse(file, undefined, /not a regular file/u, /regular JSON file/u);
  rmSync(file, { recursive: true });
  for (const path of [dir, home]) {
    chmodSync(path, 0o775);
    refuse(path, undefined, /writable by group or others/u, /^chmod go-w -- /u);
    chmodSync(path, 0o700);
  }
  const target = join(home, "target");
  folder(target);
  rmSync(dir, { recursive: true });
  symlinkSync(target, dir);
  refuse(
    dir,
    undefined,
    /is a symbolic link/u,
    /you own every fragment.*mkdir -m 700 -- .*cp -R -- /u,
  );
  rmSync(dir);
  folder(dir);
  chmodSync(dir, 0o600);
  refuse(dir, undefined, /is not searchable/u, /^chmod u\+x -- /u);
  chmodSync(dir, 0o700);
  rmSync(dir, { recursive: true });
  writeFileSync(dir, "", { mode: 0o600 });
  refuse(dir, undefined, /not a directory/u, /mkdir -m 700/u);
});
void test("links and foreign files are read through their target or moved aside for review", (t) => {
  const { home, base } = fixture(t);
  const real = join(home, "real");
  folder(real);
  write(join(real, "custom.json"), {});
  rmSync(base);
  symlinkSync(join(real, "custom.json"), base);
  refuse(
    base,
    undefined,
    /is a symbolic link/u,
    /^Read the link target .*export AGENT_EVIDENCE_CONFIG="\$\(realpath -- /u,
  );
  const link = join(home, "link");
  symlinkSync(real, link);
  process.env.AGENT_EVIDENCE_CONFIG = join(link, "custom.json");
  refuse(
    link,
    undefined,
    /is a symbolic link/u,
    /export AGENT_EVIDENCE_CONFIG="\$\(realpath -- .*"\/custom\.json$/u,
  );
  process.env.AGENT_EVIDENCE_CONFIG = join(real, "custom.json");
  const getuid = process.getuid;
  assert.ok(getuid);
  const uid = getuid.call(process);
  for (const [foreign, path, action] of [
    [1, real, /^Review the files in .*set AGENT_EVIDENCE_CONFIG to that file\.$/u],
    [2, join(real, "custom.json"), /^mv -- \S+ \S+\.foreign, then review it/u],
  ] as const) {
    // Files owned by another user need root to create; report one as foreign.
    let calls = 0;
    process.getuid = () => (++calls === foreign ? uid + 1 : uid);
    try {
      refuse(path, undefined, /is owned by another user/u, action);
    } finally {
      process.getuid = getuid;
    }
  }
});
