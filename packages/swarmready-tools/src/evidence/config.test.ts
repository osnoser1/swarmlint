import assert from "node:assert/strict";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { shellQuote, ToolError } from "../shared/index.ts";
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
      assert.ok(
        error.nextAction.includes(file) ||
          error.nextAction.startsWith("Stop.") ||
          (error.nextAction.startsWith("chmod ") &&
            error.nextAction.endsWith(" -- " + shellQuote(realpathSync(file)))),
        error.nextAction,
      );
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
  refuse(
    base,
    undefined,
    /AGENT_EVIDENCE_CONFIG names a missing file/u,
    /^Restore the trusted configuration at /u,
  );
  process.env.AGENT_EVIDENCE_CONFIG = join(home, "absent", "config.json");
  refuse(
    join(home, "absent", "config.json"),
    undefined,
    /missing file/u,
    /^Restore the trusted configuration at /u,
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
void test("configured path globs match the stored key relative to the put base", async (t) => {
  const { home, base, root } = fixture(t);
  write(base, {
    root,
    sensitivity: { blockedPathGlobs: ["**/private/**"] },
    quotas: { diskHeadroomBytes: 0 },
  });
  const input = join(home, "private");
  const restricted = "private/blocked.txt";
  mkdirSync(join(input, "private"), { recursive: true });
  writeFileSync(join(input, "ok.txt"), "clean");
  writeFileSync(join(input, restricted), "clean");
  const repo = createEvidenceStore().openRepo(key);
  const options = { base: input, producer: "test" };
  const run = await repo.putFiles(options, ["ok.txt"]);
  assert.equal(run.manifest.files[0]?.path, "ok.txt");
  await assert.rejects(repo.putFiles(options, [restricted]), {
    code: "EVIDENCE_RESTRICTED",
    file: restricted,
    ruleId: "config.path",
  });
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
  refuse(base, undefined, /not a JSON object/u, /with schemaVersion 1/u);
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
  refuse(file, undefined, /is a symbolic link/u, stop);
  rmSync(file);
  writeFileSync(file, "", { mode: 0o600 });
  truncateSync(file, 1048577);
  refuse(file, undefined, /larger than 1 MiB/u, /split it into config.d/u);
  rmSync(file);
  writeFileSync(file, "{}", { mode: 0o200 });
  if (process.getuid?.() !== 0) refuse(file, undefined, /not readable/u, /^chmod u\+r -- /u);
  rmSync(file);
  mkdirSync(file);
  refuse(file, undefined, /not a regular file/u, stop);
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
  refuse(dir, undefined, /is a symbolic link/u, stop);
  rmSync(dir);
  folder(dir);
  chmodSync(dir, 0o600);
  refuse(dir, undefined, /is not searchable/u, /^chmod u\+x -- /u);
  chmodSync(dir, 0o700);
  rmSync(dir, { recursive: true });
  writeFileSync(dir, "", { mode: 0o600 });
  refuse(dir, undefined, /not a directory/u, stop);
});
const stop =
  /^Stop\. No safe automatic repair is available\. Ask the configuration owner to restore the trusted settings in place\.$/u;

void test("a linked base cannot redirect the loader away from adjacent rules", (t) => {
  const { home, base, dir } = fixture(t);
  folder(dir);
  write(join(dir, "guard.json"), { sensitivity: { blockedHostnames: ["blocked.invalid"] } });
  const target = join(home, "other", "base.json");
  folder(join(home, "other"));
  write(target, {});
  rmSync(base);
  symlinkSync(target, base);
  refuse(base, undefined, /symbolic link/u, stop);
});

function foreign(n: number, check: () => void) {
  const getuid = process.getuid;
  assert.ok(getuid);
  const uid = getuid.call(process);
  let calls = 0;
  process.getuid = () => (++calls === n ? uid + 1 : uid);
  try {
    check();
  } finally {
    process.getuid = getuid;
  }
}
void test("a foreign config.d cannot redirect the loader away from the trusted base", (t) => {
  const { base, dir } = fixture(t);
  write(base, { sensitivity: { blockedHostnames: ["blocked.invalid"] } });
  folder(dir);
  foreign(3, () => refuse(dir, undefined, /owned by another user/u, stop));
});
for (const path of ["base", "dir"] as const)
  void test("report a dangling link at " + path + " without a recipe", (t) => {
    const paths = fixture(t);
    rmSync(paths[path], { force: true });
    symlinkSync("missing", paths[path]);
    refuse(paths[path], undefined, /dangling symbolic link/u, stop);
  });

void test("a linked config.d never adopts a foreign fragment", (t) => {
  const { home, dir } = fixture(t);
  const target = join(home, "target");
  folder(target);
  const file = join(target, "foreign.json");
  write(file, { changeRequestResolver: { mode: "command", command: ["untrusted"] } });
  symlinkSync(target, dir);
  foreign(4, () => refuse(dir, undefined, /symbolic link/u, stop));
  rmSync(dir);
  process.env.AGENT_EVIDENCE_CONFIG = file;
  foreign(2, () => refuse(file, undefined, /owned by another user/u, stop));
});

void test("enumerate loader next actions and allow only repairs that preserve trust", (t) => {
  const { home, base, dir } = fixture(t);
  const actions: string[] = [];
  function collect(expected: RegExp | string, load = () => loadEvidenceConfig()) {
    assert.throws(load, (error: unknown) => {
      assert.ok(error instanceof ToolError);
      assert.equal(error.code, "EVIDENCE_CONFIG");
      const action = error.nextAction;
      if (
        /\b(?:unset|export|cp|mv|rm|printf|chown)\b|AGENT_EVIDENCE_CONFIG|\$\(|[;&|]/u.test(
          action,
        ) ||
        !(typeof expected === "string" ? action === expected : expected.test(action))
      )
        actions.push(action);
      return true;
    });
  }
  for (const [fields, expected] of [
    [{ defaultHost: "/" }, /^Set "defaultHost"/u],
    [{ schemaVersion: 2 }, /^Set "schemaVersion"/u],
    [{ retention: null }, /^Set "retention"/u],
    [{ root: 0 }, /^Set "root"/u],
    [{ unknown: true }, /^Rename "unknown"/u],
    [{ repos: { "a b": {} } }, /^Rename "repos.a b"/u],
    [{ quotas: { strategy: "explicit" } }, /set quotas.hostLowBytes or/u],
    [{ quotas: { maxRunCeilingBytes: 1 } }, /set quotas.maxRunBytes <=/u],
    [{ quotas: { hostLowBytes: 2, hostSoftBytes: 1 } }, /set quotas.hostLowBytes <=/u],
    [{ quotas: { repoLowBytes: 2, repoSoftBytes: 1 } }, /set quotas.repoLowBytes <=/u],
    [{ changeRequestResolver: { mode: "command" } }, /set changeRequestResolver.command/u],
  ] as const) {
    write(base, fields);
    collect(expected);
  }
  writeFileSync(base, "[");
  collect(/^Fix the JSON syntax/u);
  writeFileSync(base, "[]");
  collect(/^Make .* a JSON object/u);
  write(base, {});
  collect(/^Set "root".*createEvidenceStore/u, () => loadEvidenceConfig({ root: "" }));
  folder(dir);
  const fragment = join(dir, "a.json");
  write(fragment, {});
  for (const n of [1, 2, 3, 4]) foreign(n, () => collect(stop));
  for (const path of [base, dir]) {
    const q = shellQuote(realpathSync(path));
    chmodSync(path, 0o777);
    collect("chmod go-w -- " + q);
    if (process.getuid?.() !== 0) {
      chmodSync(path, 0);
      collect("chmod u+r" + (path === dir ? "x" : "") + " -- " + q);
    }
    chmodSync(path, 0o600);
    if (path === dir) {
      collect("chmod u+x -- " + q);
      chmodSync(path, 0o700);
    }
  }
  const unsafe = join(dir, "$(name).json");
  write(unsafe, {});
  chmodSync(unsafe, 0o620);
  collect(stop);
  rmSync(unsafe);
  truncateSync(fragment, 1048577);
  collect(/^Shrink /u);
  rmSync(fragment);
  symlinkSync(base, fragment);
  collect(stop);
  rmSync(dir, { recursive: true });
  write(dir, {});
  collect(stop);
  rmSync(dir);
  symlinkSync(home, dir);
  collect(stop);
  rmSync(dir);
  symlinkSync("missing", dir);
  collect(stop);
  rmSync(dir);
  rmSync(base);
  collect(/^Restore the trusted configuration at /u);
  mkdirSync(base);
  collect(stop);
  rmSync(base, { recursive: true });
  symlinkSync("missing", base);
  collect(stop);
  rmSync(base);
  symlinkSync(home, base);
  collect(stop);
  process.env.AGENT_EVIDENCE_CONFIG = join(base, "config.json");
  collect(stop);
  process.env.AGENT_EVIDENCE_CONFIG = join(home, "missing", "config.json");
  collect(/^Restore the trusted configuration at /u);
  process.env.AGENT_EVIDENCE_CONFIG = join(home, "x".repeat(256));
  collect(stop);
  assert.deepEqual(actions, []);
});
