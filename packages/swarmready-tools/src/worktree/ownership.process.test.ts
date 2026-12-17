import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, after } from "node:test";

import { shellQuote } from "../shared/output.ts";
import { inventory } from "./inventory.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "ownership-")));
after(() => rmSync(root, { recursive: true, force: true }));
const repo = join(root, "repo"),
  topic = join(root, "topic"),
  detached = join(root, "detached");
mkdirSync(repo);
function git(...args: string[]) {
  return execFileSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}
git("init", "-b", "main");
git(
  "-c",
  "user.name=Test",
  "-c",
  "user.email=test@localhost",
  "commit",
  "--allow-empty",
  "-m",
  "Initial",
);
git("worktree", "add", "-b", "topic", topic);
git("worktree", "add", "--force", join(root, "second"), "topic");
git("worktree", "add", "--detach", detached);
const admin = (path: string) => git("-C", path, "rev-parse", "--absolute-git-dir");
const head = git("rev-parse", "HEAD");
const sub = join(topic, "sub");
mkdirSync(sub);
const file = join(root, "snapshot file"),
  config = join(root, "config");
const now = Date.parse("2026-01-01T12:00:00.000Z");
const stamp = (delta: number) => new Date(now + delta).toISOString();
const ids = ["plan-store", "harness:fixture"];
const sources = ids.map((id) => ({ id, status: "ok" }));
const policy = { repo: "org/project", requiredSources: ids, maxAgeMs: 1000, file };
const snapshot = {
  repo: policy.repo,
  observed_at: stamp(-1000),
  valid_until: stamp(1000),
  complete: true,
  sources,
  claims: [],
};
const active = { state: "active", owner_ref: "opaque" };
const branch = "refs/heads/topic";
const pr = { forge: "github", repo: policy.repo, id: "7", head_sha: head };
const options = {
  repo,
  cwd: repo,
  defaultBranch: "main",
  refs: [],
  patterns: [],
  ownership: config,
  now: () => now,
  processes: () => [],
};
function inspect(change: object = {}, overrides: object = {}, settings: object = {}, raw?: string) {
  writeFileSync(config, JSON.stringify({ ...policy, ...settings }));
  writeFileSync(file, raw ?? JSON.stringify({ ...snapshot, ...change }));
  const rows = inventory({ ...options, ...overrides });
  for (const row of rows) assert.equal(row.verdict, "keep");
  return rows;
}
function candidate(rows: ReturnType<typeof inventory>, path = topic) {
  const row = rows.find((r) => r.path === path);
  assert.ok(row);
  return row;
}
const owned = "WL-active-orchestration-owner ";
const unknown = "WL-unknown-orchestration-owner ";
const busy = "WL-checkout-process ";
const query = "cat " + shellQuote(file);
for (const [name, selector, path] of [
  ["thread path", { path: topic }, topic],
  ["delegate admin_dir", { admin_dir: admin(topic) }, topic],
  ["detached delegate path", { path: detached }, detached],
  ["detached thread admin_dir", { admin_dir: admin(detached) }, detached],
  ["detached PR at exact HEAD", { pr }, detached],
] as const)
  void test(owned + name, () => {
    const row = candidate(inspect({ claims: [{ ...active, ...selector }] }), path);
    assert.equal(row.reason, "active-orchestration-owner");
    assert.equal(row.next, query);
  });
for (const item of ["in progress", "pending", "blocked"])
  for (const [key, selector] of Object.entries({ branch: { branch }, pr: { pr } }))
    void test(owned + item + " " + key + " covers every matching checkout", () => {
      const rows = inspect({ claims: [{ ...selector, state: "active", owner_ref: item }] });
      const matches = rows.filter((r) => r.branch === "topic");
      assert.equal(matches.length, 2);
      for (const row of matches) assert.equal(row.reason, "active-orchestration-owner");
      assert.equal(
        candidate(rows, detached).reason,
        key === "branch" ? "inspection-incomplete" : "active-orchestration-owner",
      );
    });
for (const [name, change] of Object.entries({
  "missing observed_at": { observed_at: undefined },
  "missing valid_until": { valid_until: undefined },
  "invalid observed_at": { observed_at: "2026-02-30T00:00:00.000Z" },
  "invalid valid_until": { valid_until: "tomorrow" },
  "future observation": { observed_at: stamp(1) },
  "elapsed validity": { valid_until: stamp(0) },
  "excessive age": { observed_at: stamp(-1001) },
  "wrong repository": { repo: "other/project" },
  "empty sources": { sources: [] },
  "missing plan-store": { sources: sources.slice(1) },
  "missing harness:fixture": { sources: sources.slice(0, 1) },
  "duplicate source IDs": { sources: [...sources, ...sources] },
  "failed extra source": { sources: [...sources, { id: "other", status: "failed" }] },
  "incomplete with all sources ok": { complete: false },
  "incomplete with matching clear": {
    complete: false,
    claims: [{ ...active, branch, state: "clear" }],
  },
  "explicit unknown": { claims: [{ ...active, branch, state: "unknown" }] },
  "conflicting claims": {
    claims: [
      { ...active, branch },
      { ...active, branch, state: "clear" },
    ],
  },
  "invalid state": { claims: [{ ...active, path: repo, state: "done" }] },
  "invalid full branch": { claims: [{ ...active, branch: "refs/heads/a..b" }] },
  "noncanonical admin_dir": { claims: [{ ...active, admin_dir: admin(topic) + "/." }] },
  "missing PR identifier": { claims: [{ ...active, pr: { ...pr, id: undefined } }] },
  "missing selector": { claims: [active] },
  "multiple selectors": { claims: [{ ...active, path: repo, branch: "refs/heads/main" }] },
  "noncanonical path": { claims: [{ ...active, path: repo + "/../repo" }] },
  "short branch": { claims: [{ ...active, branch: "other" }] },
  "missing owner_ref": { claims: [{ state: "active", path: repo }] },
  ...Object.fromEntries(
    Object.entries({
      absent: undefined,
      abbreviated: head.slice(0, 8),
      malformed: "z".repeat(head.length),
      "wrong object format": "a".repeat(head.length === 40 ? 64 : 40),
    }).map(([kind, head_sha]) => [
      kind + " head_sha on unrelated PR",
      { claims: [{ ...active, pr: { ...pr, id: "9", head_sha } }] },
    ]),
  ),
}))
  void test(unknown + name, () => {
    const row = candidate(inspect(change));
    assert.equal(row.reason, "unknown-orchestration-owner");
    assert.equal(row.next, query);
  });
for (const [name, settings] of Object.entries({
  "empty required set": { requiredSources: [] },
  "nonpositive maximum age": { maxAgeMs: 0 },
  "missing file": { file: file + ".missing" },
}))
  void test(unknown + name, () =>
    assert.equal(candidate(inspect({}, {}, settings)).reason, "unknown-orchestration-owner"),
  );
for (const [name, ownership] of [
  ["unset", undefined],
  ["failed configuration", file + ".missing"],
] as const)
  void test(unknown + name, () =>
    assert.equal(candidate(inspect({}, { ownership })).reason, "unknown-orchestration-owner"),
  );
const producer = join(root, "producer.cjs"),
  calls = join(root, "calls");
writeFileSync(
  producer,
  `const fs=require("node:fs");fs.appendFileSync(process.argv[2],"x");process.stdout.write(fs.readFileSync(process.argv[3]));process.exitCode=Number(process.argv[4]);`,
);
for (const [name, exit, output] of [
  [
    "detached harness failed to report delegate, exit zero",
    0,
    JSON.stringify({
      ...snapshot,
      complete: false,
      sources: [sources[0], { id: ids[1], status: "failed" }],
    }),
  ],
  ["nonzero exit with clear envelope", 1, JSON.stringify(snapshot)],
  ["malformed output", 0, "{"],
  ["multiple envelopes", 0, JSON.stringify(snapshot).repeat(2)],
  ["adapter error", 0, ""],
  ["adapter timeout", 0, ""],
  ["one query per pass", 0, JSON.stringify(snapshot)],
] as const)
  void test(unknown + name, () => {
    const command =
      name === "adapter error"
        ? [join(root, "absent")]
        : name === "adapter timeout"
          ? [process.execPath, "-e", "for (;;) {}"]
          : [process.execPath, producer, calls, file, String(exit), "{repo-dir}"];
    const settings = { file: undefined, command, timeoutMs: name === "adapter timeout" ? 1 : 5000 };
    writeFileSync(calls, "");
    const run = () => candidate(inspect({}, {}, settings, output), detached);
    const row = run();
    if (name === "one query per pass") {
      assert.equal(row.reason, "inspection-incomplete");
      run();
      assert.equal(readFileSync(calls, "utf8"), "xx");
    } else {
      assert.equal(row.reason, "unknown-orchestration-owner");
      assert.equal(
        row.next,
        command.map((s) => shellQuote(s === "{repo-dir}" ? repo : s)).join(" "),
      );
    }
  });
void test(unknown + "fresh complete unmatched passes without clear", () => {
  assert.equal(
    candidate(
      inspect({ claims: [{ ...active, pr: { ...pr, head_sha: "a".repeat(head.length) } }] }),
      detached,
    ).reason,
    "inspection-incomplete",
  );
});
void test(unknown + "matching clear", () =>
  assert.equal(
    candidate(inspect({ claims: [{ ...active, branch, state: "clear" }] })).reason,
    "inspection-incomplete",
  ),
);
for (const ownership of ["none", config])
  void test(
    unknown + (ownership === "none" ? "explicit none" : "snapshot") + " preserves independent keep",
    () => {
      const row = candidate(inspect({}, { ownership, refs: [branch] }));
      assert.equal(row.ownership, ownership === "none" ? "none" : "snapshot");
      assert.equal(row.reason, "protected-branch");
    },
  );
void test(unknown + "final observation predates release", () =>
  assert.equal(candidate(inspect({}, { releasedAt: now })).reason, "unknown-orchestration-owner"),
);
void test(busy + "another process with cwd in subdirectory", async (t) => {
  const child = spawn(
    process.execPath,
    ["-e", "console.log(process.cwd()); process.stdin.resume()"],
    { cwd: sub },
  );
  t.after(() => {
    child.kill();
  });
  const data: unknown = (await once(child.stdout, "data"))[0];
  const processes = () => [String(data).trim()];
  assert.equal(candidate(inspect({}, { processes })).reason, "checkout-process");
  if (process.platform === "linux")
    assert.equal(candidate(inspect({}, { processes: undefined })).reason, "checkout-process");
});
void test(busy + "open file", () =>
  assert.equal(
    candidate(inspect({}, { processes: () => [join(topic, ".git")], ownership: "none" })).reason,
    "checkout-process",
  ),
);
void test(busy + "unavailable inspection", () =>
  assert.equal(
    candidate(
      inspect(
        {},
        {
          processes: () => {
            throw new Error();
          },
        },
      ),
    ).reason,
    "unknown-checkout-process",
  ),
);
void test(busy + "sibling prefix and read-only inspection", () => {
  const metadata = () =>
    [topic, admin(topic), join(admin(topic), "index")].map((p) => statSync(p).mtimeMs);
  const before = metadata();
  assert.equal(
    candidate(inspect({}, { processes: () => [topic + "-other"] })).reason,
    "inspection-incomplete",
  );
  assert.deepEqual(metadata(), before);
});
void test(unknown + "foreign PR at the same commit does not match", () => {
  assert.equal(
    candidate(inspect({ claims: [{ ...active, pr: { ...pr, repo: "other/project" } }] }), detached)
      .reason,
    "inspection-incomplete",
  );
});
void test(unknown + "snapshot expires between candidates", () => {
  let time = now;
  const rows = inspect(
    { observed_at: stamp(0) },
    {
      now: () => time,
      processes: () => {
        time += 1000;
        return [];
      },
    },
  );
  assert.equal(rows[1]?.reason, "inspection-incomplete");
  assert.equal(rows[2]?.reason, "unknown-orchestration-owner");
});
void test(unknown + "CLI reports explicit none in text and JSON", () => {
  const cli = (...flags: string[]) =>
    execFileSync(
      process.execPath,
      [
        join(import.meta.dirname, "../cli.ts"),
        "worktree",
        "inventory",
        "--ownership",
        "none",
        ...flags,
      ],
      { cwd: repo, encoding: "utf8" },
    );
  assert.match(cli(), /ownership=none/u);
  assert.match(cli("--json"), /"ownership":"none"/u);
});
