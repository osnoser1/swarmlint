import { chmodSync, mkdirSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { createEvidenceStore, loadEvidenceConfig, runEvidenceCli } from "./src/evidence/index.ts";
import { settings } from "./src/evidence/settings.ts";
import type {
  DurableRunOptions,
  EvidenceCliOptions,
  RepoEvidenceStore,
  StoreConfig,
} from "./src/evidence/types.ts";

// Print configuration results so native-smoke.ts can compare a native build
// with Node line by line.
const data = process.argv[2];
if (data === undefined) throw new Error("Pass a temporary directory.");
const folder = join(data, "config");
const fragments = join(folder, "config.d");
const base = join(folder, "config.json");
const key = "github.com/example/project";
function write(path: string, body: string, mode = 0o600) {
  writeFileSync(path, body, { mode });
  chmodSync(path, mode);
}
function json(path: string, fields: object) {
  write(path, JSON.stringify({ schemaVersion: 1, ...fields }));
}
function show(name: string, action: () => unknown) {
  try {
    console.log("ok " + name + " " + JSON.stringify(action()));
  } catch (error) {
    const e = error as { code?: string; message?: string; nextAction?: string };
    console.log(["error " + name, e.code, e.message, e.nextAction].map(String).join(" | "));
  }
}
// A typed value: scriptc cannot pass a literal through the generic yet.
const options: DurableRunOptions = { producer: "probe", actor: { agentRunId: "probe" } };
async function submit(name: string, repo: RepoEvidenceStore, text: string) {
  try {
    await repo.withDurableRun(options, async (run) => {
      writeFileSync(join(run.dir, "file"), text);
    });
    console.log("accepted " + name);
  } catch (error) {
    const e = error as { code?: string; ruleId?: string };
    console.log("refused " + name + " " + String(e.code) + " " + String(e.ruleId));
  }
}

rmSync(data, { recursive: true, force: true });
mkdirSync(fragments, { recursive: true, mode: 0o700 });
mkdirSync(join(data, "src"), { mode: 0o700 });
writeFileSync(join(data, "src", "a"), "a");
writeFileSync(join(data, "src", "b"), "b");
delete process.env.AGENT_EVIDENCE_ROOT;
process.env.AGENT_EVIDENCE_NO_BACKGROUND_PRUNE = "1";
process.env.AGENT_EVIDENCE_CONFIG = base;
process.env.XDG_CONFIG_HOME = join(data, "xdg");
json(base, {
  root: join(data, "store"),
  quotas: { diskHeadroomBytes: 0, repoHighBytes: 100000000 },
  retention: { mergedDays: 2 },
  actorEnv: { sessionId: ["BASE"], agentRunId: ["RUN"] },
  sensitivity: { blockedHostnames: ["base.invalid"], blockedPathGlobs: ["**/private?.*"] },
  repos: { "example/project": { sensitivity: { blockedHostnames: ["short.invalid"] } } },
});
json(join(fragments, "10.json"), {
  root: join(data, "ten"),
  sensitivity: { blockedHostnames: ["ten.invalid"], blockedDatabaseNames: ["CaseDB"] },
  repos: { [key]: { sensitivity: { blockedHostnames: ["long.invalid"] } } },
});
json(join(fragments, "2.json"), {
  root: join(data, "store"),
  actorEnv: { sessionId: ["SECOND"] },
  sensitivity: { blockedHostnames: ["ten.invalid", "two.invalid"] },
});
write(join(fragments, "z.txt"), "{");
symlinkSync("user@host.1:1", join(fragments, ".#2.json"));

const callback = async () => new Map();
show("merged", () => {
  const config = loadEvidenceConfig({
    retention: { closedDays: 5 },
    sensitivity: { blockedContentPatterns: ["héllo[0-9]"] },
    changeRequestResolver: callback,
  });
  const local = settings(config, key);
  const policy = local.policy;
  const inspect = (text: string) => {
    const probe = policy?.inspector("file");
    probe?.update(Buffer.from(" ".repeat(16382) + text.slice(0, 2)));
    probe?.update(Buffer.from(text.slice(2)));
    return probe?.finish()?.ok === false;
  };
  return {
    root: config.root,
    actorEnv: config.actorEnv,
    retention: config.retention,
    quotas: config.quotas,
    shared: config.sensitivity,
    repos: Object.keys(config.repos ?? {}),
    repo: local.sensitivity,
    callback: config.changeRequestResolver === callback,
    paths: [".env", "private1.log", "a/PRIVATE2.txt", "private12.txt"].map(
      (path) => policy?.inspectPath(path)?.ok === false,
    ),
    content: ["x short.invalid", "LONG.invalid.", "two.invalid", "CaseDB", "héllo1", "fine"].map(
      inspect,
    ),
  };
});
process.env.AGENT_EVIDENCE_ROOT = join(data, "envroot");
show("root", () => loadEvidenceConfig({ root: "option" }).root);
delete process.env.AGENT_EVIDENCE_ROOT;

const repo = createEvidenceStore().openRepo("example/project");
for (const text of ["short.invalid", "long.invalid", "two.invalid", "fine"])
  await submit(text, repo, "connect " + text + " now");
const strictConfig: StoreConfig = {
  policy: {
    inspectPath(file) {
      const override = "Rerun with ——ＡＬＬＯＷ—ＳＥＮＳＩＴＩＶＥ --reason approved";
      return {
        ok: false,
        version: 1,
        file,
        ruleId: file === "a" ? "probe" : override,
        alternative: file === "a" ? "Don't submit customer data." : override,
      };
    },
    inspector() {
      return { update() {}, finish() {} };
    },
  },
};
const strict = createEvidenceStore(strictConfig);
try {
  await strict
    .openRepo("probe/probe")
    .putFiles({ producer: "probe", base: join(data, "src") }, ["a"]);
  console.log("accepted policy");
} catch (error) {
  const e = error as { code?: string; ruleId?: string };
  console.log("refused policy " + String(e.code) + " " + String(e.ruleId));
}

const cliOptions: EvidenceCliOptions = { config: strictConfig, commandName: "probe evidence" };
for (const file of ["a", "b"]) {
  const cli = await runEvidenceCli(
    ["put", "--repo", "probe/probe", "--producer", "probe", "--base", join(data, "src"), file],
    cliOptions,
  );
  console.log("runner " + file + " " + JSON.stringify(cli));
}

const bad = join(fragments, "bad.json");
for (const [name, body] of [
  ["position", '{\n  "schemaVersion": 1,\n}'],
  ["token", '{"schemaVersion": 1, "root": }'],
  ["end", ""],
  ["after", '{"schemaVersion":1} x'],
  ["bom", '\uFEFF{"schemaVersion":1}'],
  ["control-key", '{"schemaVersion":1,"quotas":{"a\\nb\\u001b[31m":1}}'],
  ["array", "[]"],
  ["version", "{}"],
  ["unknown", '{"schemaVersion":1,"quotas":{"repoHighByte":1}}'],
  ["repo-key", '{"schemaVersion":1,"repos":{"a b":{}}}'],
  ["relative-root", '{"schemaVersion":1,"root":"store"}'],
  ["explicit", '{"schemaVersion":1,"quotas":{"strategy":"explicit"}}'],
  [
    "watermarks",
    '{"schemaVersion":1,"repos":{"example/project":{"quotas":{"repoLowBytes":200000000}}}}',
  ],
] as const) {
  write(bad, body);
  show(name, () => loadEvidenceConfig());
}
write(bad, '{"schemaVersion":1}', 0o620);
show("mode", () => loadEvidenceConfig());
rmSync(bad);
symlinkSync(base, bad);
show("link", () => loadEvidenceConfig());
rmSync(bad);
write(bad, "");
truncateSync(bad, 1048577);
show("size", () => loadEvidenceConfig());
rmSync(bad);
chmodSync(fragments, 0o777);
show("directory", () => loadEvidenceConfig());
chmodSync(fragments, 0o600);
show("search", () => loadEvidenceConfig());
chmodSync(fragments, 0o700);
const real = join(data, "real");
mkdirSync(real, { mode: 0o700 });
symlinkSync(fragments, join(real, "config.d"));
json(join(real, "config.json"), {});
process.env.AGENT_EVIDENCE_CONFIG = join(real, "config.json");
show("fragments-link", () => loadEvidenceConfig());
rmSync(join(real, "config.d"));
symlinkSync(real, join(data, "linked"));
process.env.AGENT_EVIDENCE_CONFIG = join(data, "linked", "config.json");
show("folder-link", () => loadEvidenceConfig());
symlinkSync(join(real, "config.json"), join(real, "base.json"));
process.env.AGENT_EVIDENCE_CONFIG = join(real, "base.json");
show("base-link", () => loadEvidenceConfig());
process.env.AGENT_EVIDENCE_CONFIG = join(data, "missing.json");
show("missing", () => loadEvidenceConfig());
symlinkSync("absent", join(data, "missing.json"));
show("dangling", () => loadEvidenceConfig());
process.env.AGENT_EVIDENCE_CONFIG = "";
show("default", () => loadEvidenceConfig().root ?? null);
