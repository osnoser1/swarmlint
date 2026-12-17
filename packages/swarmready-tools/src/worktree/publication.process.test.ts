import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
  renameSync,
  readdirSync,
  statSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import type { Observation, Pull } from "./forge.ts";
import type { Options } from "./gate.ts";
import { inspectGit } from "./git.ts";
import { inventory } from "./inventory.ts";

const pending = "inspection-incomplete";
const repository = "org/project";
function fixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "publication-")));
  const originalEnv = process.env;
  process.env = { ...originalEnv, HOME: root, XDG_CONFIG_HOME: root };
  t.after(() => {
    process.env = originalEnv;
    rmSync(root, { recursive: true, force: true });
  });
  const repo = join(root, "repo"),
    topic = join(root, "topic"),
    remote = join(root, "server");
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=fixture@localhost", ...args], {
      cwd: root,
      env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    })
      .toString()
      .trim();
  const main = (...a: string[]) => git("-C", repo, ...a);
  const checkoutGit = (...a: string[]) => git("-C", topic, ...a);
  const server = (...a: string[]) => git("-C", remote, ...a);
  git("init", "-b", "main", repo);
  main("commit", "--allow-empty", "-m", "base");
  main("worktree", "add", "-b", "topic", topic);
  writeFileSync(join(topic, "file"), "patch\n");
  checkoutGit("add", "file");
  checkoutGit("commit", "-m", "change");
  const head = checkoutGit("rev-parse", "HEAD"),
    base = main("rev-parse", "HEAD");
  git("init", "--bare", remote);
  main("remote", "add", "origin", remote);
  main("push", "origin", "topic");
  const pull: Pull = {
    number: 1,
    repository,
    branch: "topic",
    head,
    state: "merged",
    labels: [],
    labelsComplete: true,
  };
  const observation: Observation = {
    pulls: [pull],
    observedAt: 95,
    expiresAt: 105,
    complete: true,
    upstream: "present",
  };
  let calls = 0;
  const commands: string[][] = [];
  const deadlines: number[] = [];
  const options: Options = {
    remoteLookup: async (cwd, args, timeout) => {
      commands.push(args);
      deadlines.push(timeout);
      const { inspectRemote } = await import("./git.ts");
      return inspectRemote(cwd, args, timeout);
    },
    repo,
    cwd: repo,
    refs: [],
    patterns: [],
    defaultBranch: "main",
    trustedRemotes: new Map([["origin", remote]]),
    forge: {
      repository,
      maxAgeMs: 10,
      now: () => 100,
      lookup: () => {
        calls++;
        return observation;
      },
    },
  };

  const run = async () =>
    (
      await inventory(options, (cwd, args) => {
        commands.push(args);
        return inspectGit(cwd, args);
      })
    ).filter((r) => r.path !== repo);
  const row = async () => {
    const result = (await run()).find((r) => r.path === topic);
    assert.ok(result);
    assert.equal(result.verdict, "keep");
    return result;
  };
  const reason = async () => (await row()).reason;
  const remove = () => {
    server("update-ref", "-d", "refs/heads/topic");
    main("fetch", "--prune", "origin");
    observation.upstream = "deleted";
  };
  return {
    root,
    repo,
    topic,
    remote,
    head,
    base,
    checkoutGit,
    main,
    server,
    pull,
    observation,
    options,
    commands,
    deadlines,
    run,
    row,
    reason,
    remove,
    calls: () => calls,
  };
}
void test("WL-clean-idle", async (t) => {
  const f = fixture(t);
  const index = f.checkoutGit("rev-parse", "--absolute-git-dir") + "/index";
  const snapshot = () => [
    readFileSync(index),
    ...readdirSync(f.root, { recursive: true, encoding: "utf8" })
      .sort()
      .map((p) => [p, statSync(join(f.root, p), { bigint: true }).ctimeNs]),
  ];
  utimesSync(join(f.topic, "file"), 1, 1);
  const before = snapshot();
  for (let i = 0; i < 2; i++) assert.equal(await f.reason(), pending);
  assert.equal(f.calls(), 2);
  assert.deepEqual(snapshot(), before);
});
void test("WL-local-only-commit", async (t) => {
  const f = fixture(t);
  f.checkoutGit("commit", "--allow-empty", "-m", "local change");
  const sha = f.checkoutGit("rev-parse", "HEAD");
  assert.equal(await f.reason(), "unpublished-head");
  f.checkoutGit("switch", "--detach");
  assert.equal(await f.reason(), "unpublished-commit");
  f.checkoutGit("update-ref", "refs/worktree/save", sha);
  f.checkoutGit("branch", "-f", "topic", f.head);
  f.checkoutGit("switch", "topic");
  assert.equal(await f.reason(), "unpublished-commit");
});
for (const state of ["merged", "closed"] as const) {
  void test(
    state === "merged" ? "WL-deleted-upstream-merged-pr" : "WL-closed-pr-exact-head",
    async (t) => {
      const f = fixture(t);
      f.pull.state = state;
      const ref = "refs/pull/1/head";
      f.server("update-ref", ref, f.head);
      f.remove();
      assert.equal(await f.reason(), "unknown-pr");
      f.observation.retained_head_sha = f.server("rev-parse", ref);
      assert.equal(await f.reason(), pending);
      assert.equal(f.server("rev-parse", ref), f.head);
      f.server("update-ref", ref, f.base);
      f.observation.retained_head_sha = f.server("rev-parse", ref);
      assert.equal(await f.reason(), "unknown-pr");
      f.server("update-ref", "-d", ref);
      delete f.observation.retained_head_sha;
      assert.equal(await f.reason(), "unknown-pr");
      assert.ok(f.options.forge);
      f.options.forge.lookup = () => {
        throw new Error("unreadable");
      };
      assert.equal(await f.reason(), "unknown-pr");
    },
  );
}
void test("WL-deleted-upstream-unknown", async (t) => {
  const f = fixture(t);
  f.remove();
  f.observation.pulls = [];
  assert.equal(await f.reason(), "unknown-pr");
});
void test("WL-open-pr", async (t) => {
  const f = fixture(t);
  f.observation.pulls.push({ ...f.pull, number: 2, state: "open" });
  assert.equal(await f.reason(), "open-pr");
});
void test("WL-merged-pr-exact-head", async (t) => {
  const f = fixture(t);
  f.main("merge", "--squash", "topic");
  f.main("commit", "-m", "squash");
  assert.notEqual(f.head, f.main("rev-parse", "HEAD"));
  assert.equal(await f.reason(), pending);
  assert.equal(f.calls(), 1);
});
void test("WL-terminal-pr-different-head", async (t) => {
  const f = fixture(t);
  f.checkoutGit("commit", "--allow-empty", "-m", "new");
  f.checkoutGit("push", "origin", "topic");
  assert.equal(await f.reason(), "unpublished-head");
});
void test("WL-ambiguous-pr", async (t) => {
  const f = fixture(t);
  for (const pulls of [
    [],
    [f.pull, { ...f.pull, number: 2 }],
    [{ ...f.pull, repository: "fork/project" }],
    [{ ...f.pull, branch: "other" }],
  ]) {
    f.observation.pulls = pulls;
    assert.equal(await f.reason(), "unknown-pr");
  }
  f.observation.pulls = [f.pull];
  f.checkoutGit("branch", "--set-upstream-to=origin/topic");
  f.checkoutGit("branch", "-m", "renamed");
  assert.equal(await f.reason(), "unknown-pr");
});
void test("WL-incomplete-forge-response", async (t) => {
  const f = fixture(t);
  for (const error of ["timeout", "unauthorized"]) {
    assert.ok(f.options.forge);
    f.options.forge.lookup = () => {
      throw new Error(error);
    };
    assert.equal(await f.reason(), "unknown-pr");
  }
  for (const patch of [
    { observedAt: 89 },
    { observedAt: 101 },
    { expiresAt: 100 },
    { complete: false },
    { pulls: null },
    { upstream: "unknown" },
    { pulls: [{ ...f.pull, state: "unknown" }] },
    { pulls: [{ ...f.pull, labelsComplete: false }] },
  ]) {
    assert.ok(f.options.forge);
    f.options.forge.lookup = () => ({ ...f.observation, ...patch }) as Observation;
    assert.equal(await f.reason(), "unknown-pr");
  }
});
void test("WL-detached-trusted-remote", async (t) => {
  const f = fixture(t);
  f.checkoutGit("switch", "--detach");
  f.main("worktree", "add", "--detach", join(f.root, "second"), f.base);
  assert.deepEqual(
    (await f.run()).map((r) => r.reason),
    [pending, pending],
  );
  assert.equal(f.commands.filter((a) => a.includes("ls-remote")).length, 1);
  const next = lookup(f);
  f.server("update-ref", "-d", "refs/heads/topic");
  assert.equal((await f.row()).next, next);
  assert.equal(f.main("rev-parse", "origin/topic"), f.head);
  f.server("update-ref", "refs/heads/topic", f.base);
  assert.equal((await f.row()).next, next);
  const tree = f.server("rev-parse", f.head + "^{tree}");
  const missing = f.server("commit-tree", tree, "-p", f.head, "-m", "server only");
  f.server("update-ref", "refs/heads/topic", missing);
  assert.equal((await f.row()).next, next);
  assert.throws(() => f.main("cat-file", "-e", missing));
  const known = f.main("commit-tree", tree, "-p", f.head, "-m", "known descendant");
  // A push to a matching URL can refresh tracking refs on newer Git.
  f.server("fetch", f.repo, known);
  f.server("update-ref", "refs/heads/topic", known);
  assert.equal(f.main("rev-parse", "origin/topic"), f.head);
  assert.equal(await f.reason(), pending);
  renameSync(f.remote, f.remote + "-offline");
  assert.equal((await f.row()).next, next);
  assert.equal(f.calls(), 0);
  assert.ok(f.commands.every((a) => !a.includes("fetch")));
});
void test("WL-detached-trusted-remote attached worktree ref", async (t) => {
  const f = fixture(t);
  f.checkoutGit("update-ref", "refs/worktree/save", f.head);
  f.main("push", "origin", "topic:backup");
  f.main("push", "origin", "+main:topic");
  assert.equal(await f.reason(), pending);
  f.server("update-ref", "-d", "refs/heads/backup");
  assert.equal((await f.row()).next, lookup(f, "backup"));
});
void test("WL-detached-equivalent-patch", async (t) => {
  const f = fixture(t);
  f.checkoutGit("switch", "--detach");
  f.main("commit", "--allow-empty", "-m", "target");
  f.main("cherry-pick", f.head);
  f.main("push", "origin", "+main:topic");
  assert.equal(f.main("cherry", "main", f.head), "- " + f.head);
  assert.equal(await f.reason(), "unpublished-commit");
});
void test("WL-detached-untrusted-remote", async (t) => {
  const f = fixture(t);
  f.checkoutGit("switch", "--detach");
  f.main("remote", "rename", "origin", "fork");
  assert.equal(await f.reason(), "unpublished-commit");
  f.main("remote", "rename", "fork", "origin");
  f.options.trustedRemotes = new Map([["origin", f.repo]]);
  assert.equal(await f.reason(), "unpublished-commit");
  assert.ok(f.commands.every((a) => !a.includes("ls-remote")));
});
void test("WL-incomplete-forge-response GitHub recorded response and cap", async (t) => {
  const f = fixture(t);
  const { github } = await import("./forge.ts");
  const recorded = {
    number: 7,
    state: "MERGED",
    headRefOid: f.head,
    headRefName: "topic",
    headRepository: { name: "project" },
    headRepositoryOwner: { login: "Org" },
    labels: [{ name: "retain" }],
  };
  for (const count of [1, 100, 101]) {
    const rows = [
      recorded,
      ...Array.from({ length: count - 1 }, (_, i) => ({
        ...recorded,
        number: i + 10,
        headRepositoryOwner: { login: "fork" },
      })),
    ];
    const queries: string[][] = [];
    f.options.forge = github(
      repository,
      500,
      10,
      () => 100,
      async (args) => {
        queries.push(args);
        return JSON.stringify(
          args[0] === "pr"
            ? rows
            : args[3]?.includes("matching-refs") === true
              ? []
              : { ref: "refs/pull/7/head", object: { sha: f.head, type: "commit" } },
        );
      },
    );
    assert.equal(await f.reason(), count === 1 ? pending : "unknown-pr");
    assert.equal(queries[0]?.includes("100"), true);
    if (count === 1) {
      assert.equal(queries[2]?.includes("repos/org/project/git/ref/pull/7/head"), true);
      assert.deepEqual((await f.options.forge.lookup("topic")).pulls[0]?.labels, ["retain"]);
    }
  }
});
void test("WL-detached-trusted-remote credentials and deadline", async (t) => {
  const f = fixture(t);
  f.checkoutGit("switch", "--detach");
  const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  const marker = join(f.root, "environment");
  writeFileSync(
    join(f.root, "git"),
    `#!/bin/sh
case " $* " in
 *" ls-remote "*) echo "$GIT_TERMINAL_PROMPT:$GIT_ASKPASS:$SSH_ASKPASS:$GIT_SSH_COMMAND:$GIT_OPTIONAL_LOCKS" > "${marker}"
 if [ "$STALL" = 1 ]; then while :; do :; done; fi
 exit 128;;
 *) exec "${real}" "$@";;
esac
`,
    { mode: 0o755 },
  );
  const original = process.env;
  try {
    process.env = {
      ...original,
      PATH: f.root + ":" + original.PATH,
      GIT_ASKPASS: "prompt",
      SSH_ASKPASS: "prompt",
    };
    f.options.lookupTimeoutMs = 100;
    for (const stall of ["0", "1"]) {
      process.env.STALL = stall;
      assert.equal((await f.row()).next, lookup(f));
      assert.equal(f.deadlines.at(-1), 100);
      assert.match(readFileSync(marker, "utf8"), /^0:false:false:ssh .*BatchMode=yes.*:0/u);
    }
  } finally {
    process.env = original;
  }
});

void test("WL-detached-trusted-remote custom and overlapping fetch destinations", async (t) => {
  const f = fixture(t);
  f.checkoutGit("switch", "--detach");
  f.main("config", "remote.origin.fetch", "+refs/heads/topic:refs/remotes/cache/saved");
  f.main("fetch", "origin");
  assert.equal(await f.reason(), pending);
  assert.deepEqual(
    f.commands.find((args) => args.includes("ls-remote")),
    [
      "ls-remote",
      "--refs",
      "--heads",
      "--upload-pack=git-upload-pack",
      "--",
      f.remote,
      "refs/heads/topic",
    ],
  );
  f.main("config", "--add", "remote.origin.fetch", "+refs/heads/other:refs/remotes/cache/saved");
  assert.equal(await f.reason(), "unpublished-commit");
});

function lookup(f: ReturnType<typeof fixture>, branch = "topic") {
  return (
    "git -C " +
    f.repo +
    " ls-remote --refs --heads --upload-pack=git-upload-pack -- " +
    f.remote +
    " refs/heads/" +
    branch
  );
}
for (const kind of ["grafts", "replace"]) {
  void test("WL-local-only-commit ignores " + kind, async (t) => {
    const f = fixture(t);
    f.checkoutGit("switch", "--detach", f.base);
    f.checkoutGit("commit", "--allow-empty", "-m", "unpublished");
    const x = f.checkoutGit("rev-parse", "HEAD");
    if (kind === "grafts")
      writeFileSync(join(f.repo, ".git/info/grafts"), [f.head, f.base, x].join(" ") + "\n");
    else f.main("replace", "--graft", f.head, f.base, x);
    assert.throws(() => f.server("cat-file", "-e", x));
    assert.match(f.main("branch", "-r", "--contains", x), /origin\/topic/u);
    assert.equal(await f.reason(), "unpublished-commit");
  });
}
for (const kind of ["uploadpack", "receivepack", "vcs", "insteadOf", "pushInsteadOf"]) {
  void test("WL-detached-untrusted-remote refuses " + kind, async (t) => {
    const f = fixture(t);
    f.checkoutGit("switch", "--detach");
    if (kind.endsWith("Of")) f.main("config", "url." + f.repo + "." + kind, f.remote);
    else
      f.main(
        "config",
        "remote.origin." + kind,
        kind === "vcs" ? "custom" : "git-upload-pack " + f.repo + " #",
      );
    assert.equal(await f.reason(), "unpublished-commit");
    assert.equal(
      f.commands.some((args) => args.includes("ls-remote")),
      false,
    );
  });
}
void test("WL-detached-trusted-remote rejects duplicate advertisements and reports each retry", async (t) => {
  const f = fixture(t);
  f.checkoutGit("switch", "--detach");
  const mirror = "file://" + f.remote;
  f.main("remote", "add", "mirror", mirror);
  f.main("fetch", "mirror");
  f.options.trustedRemotes?.set("mirror", mirror);
  f.options.remoteLookup = async () => Buffer.from((f.head + "\trefs/heads/topic\n").repeat(2));
  assert.equal(await f.reason(), "unpublished-commit");
  assert.equal((await f.row()).next, lookup(f) + "; " + lookup(f).replace(f.remote, mirror));
});
void test("WL-incomplete-forge-response GitHub private refs, capped labels and deleted fork", async (t) => {
  const f = fixture(t);
  const { github } = await import("./forge.ts");
  const row = {
    number: 7,
    state: "CLOSED",
    headRefOid: f.head,
    headRefName: "topic",
    headRepository: { name: "project" },
    headRepositoryOwner: { login: "org" },
    labels: [{ name: "test" }],
  };
  const target = { sha: f.head, type: "commit" };
  for (const [upstream, retained, count, expected] of [
    [target, null, 1, pending],
    [null, target, 1, pending],
    [null, null, 1, "unknown-pr"],
    [null, { sha: f.base, type: "commit" }, 1, "unknown-pr"],
    [target, null, 100, "unknown-pr"],
  ] as const) {
    const queries: string[][] = [];
    f.options.forge = github(
      repository,
      500,
      10,
      () => 100,
      async (args) => {
        queries.push(args);
        return JSON.stringify(
          args[0] === "pr"
            ? [
                { ...row, labels: Array.from({ length: count }, () => row.labels[0]) },
                { ...row, number: 8, headRepository: null, headRepositoryOwner: null },
              ]
            : args[3]?.includes("matching-refs") === true
              ? [
                  { ref: "refs/heads/topic-more", object: target },
                  ...(upstream === null ? [] : [{ ref: "refs/heads/topic", object: upstream }]),
                ]
              : retained === null
                ? null
                : { ref: "refs/pull/7/head", object: retained },
        );
      },
    );
    assert.equal(await f.reason(), expected);
    assert.equal(queries[1]?.includes("repos/org/project/git/matching-refs/heads/topic"), true);
    if (upstream === null)
      assert.equal(queries[2]?.includes("repos/org/project/git/ref/pull/7/head"), true);
  }
  f.options.forge = github(
    repository,
    500,
    10,
    () => 100,
    async (args) => {
      if (args[0] === "pr") return JSON.stringify([row]);
      throw new Error("unavailable");
    },
  );
  assert.equal(
    (await f.row()).next,
    "gh api --hostname github.com repos/org/project/git/matching-refs/heads/topic",
  );
});
void test("WL-clean-idle bounds concurrent forge queries", async (t) => {
  const f = fixture(t);
  for (let i = 0; i < 10; i++)
    f.main("worktree", "add", "-b", "parallel-" + i, join(f.root, "linked-" + i), f.head);
  let active = 0,
    peak = 0;
  assert.ok(f.options.forge);
  f.options.forge.lookup = async (branch) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise<void>((resolve) => setImmediate(resolve));
    active--;
    return { ...f.observation, pulls: [{ ...f.pull, branch }] };
  };
  assert.equal((await f.run()).filter((r) => r.reason === pending).length, 11);
  assert.equal(peak, 5);
});
void test("publication flags validate identities, deadlines and defaults", async () => {
  const { parseOptions } = await import("../tools/worktree.ts");
  for (const args of [
    ["--github-repo", "invalid"],
    ["--github-repo", repository, "--github-repo", repository],
    ["--trusted-remote", "origin"],
    ["--trusted-remote", "bad name=url"],
    ["--trusted-remote", "origin=url", "--trusted-remote", "origin=url"],
    ["--trusted-remote", "origin=line\nbreak"],
  ])
    assert.throws(() => parseOptions(args), /Invalid worktree/u);
  for (const flag of ["--lookup-timeout-ms", "--forge-max-age-ms"]) {
    for (const value of ["0", "bad", "2147483648"])
      assert.throws(() => parseOptions([flag, value]), /Invalid worktree/u);
    assert.doesNotThrow(() => parseOptions([flag, "2147483647"]));
  }
  const defaults = parseOptions(["--github-repo", repository]);
  assert.equal(defaults.forge?.maxAgeMs, 60000);
  assert.equal(defaults.lookupTimeoutMs, 15000);
  const custom = parseOptions([
    "--github-repo",
    repository,
    "--trusted-remote",
    "mirror=file:///server",
    "--lookup-timeout-ms",
    "71",
    "--forge-max-age-ms",
    "82",
  ]);
  assert.equal(custom.lookupTimeoutMs, 71);
  assert.equal(custom.forge?.maxAgeMs, 82);
  assert.equal(custom.trustedRemotes?.get("mirror"), "file:///server");
});
void test("WL-detached-trusted-remote preserves configured helpers without askpass", async (t) => {
  const f = fixture(t);
  f.checkoutGit("switch", "--detach");
  const marker = join(f.root, "helpers");
  const original = process.env.PATH;
  t.after(() => {
    process.env.PATH = original;
  });
  process.env.PATH = f.root + ":" + original;
  writeFileSync(
    join(f.root, "git-remote-fixture"),
    `#!/bin/sh
printf 'protocol=https\\nhost=example.org\\n\\n' | git credential fill >/dev/null
exit 1
`,
    { mode: 0o755 },
  );
  for (const name of ["helper", "askpass"])
    writeFileSync(
      join(f.root, name),
      "#!/bin/sh\necho " + name + ' >> "' + marker + '"\nexit 1\n',
      { mode: 0o755 },
    );
  f.main("config", "credential.helper", join(f.root, "helper"));
  f.main("config", "core.askPass", join(f.root, "askpass"));
  f.main("remote", "set-url", "origin", "fixture::repo");
  f.options.trustedRemotes = new Map([["origin", "fixture::repo"]]);
  assert.equal(await f.reason(), "unpublished-commit");
  assert.equal(readFileSync(marker, "utf8"), "helper\n");
});
void test("WL-detached-trusted-remote timeout kills a forked transport", async (t) => {
  const f = fixture(t);
  const { inspectRemote } = await import("./git.ts");
  const marker = join(f.root, "child");
  const original = process.env.PATH;
  t.after(() => {
    process.env.PATH = original;
  });
  process.env.PATH = f.root + ":" + original;
  writeFileSync(
    join(f.root, "git-remote-stall"),
    `#!/bin/sh
trap '' TERM
sleep 60 &
echo $! > "${marker}"
wait
`,
    { mode: 0o755 },
  );
  const schedule = t.mock.method(globalThis, "setTimeout");
  await assert.rejects(() => inspectRemote(f.repo, ["ls-remote", "stall::repo"], 500), /timeout/u);
  assert.equal(schedule.mock.calls[0]?.arguments[1], 500);
  const pid = Number(readFileSync(marker, "utf8"));
  assert.ok(pid > 1);
  let state = "";
  try {
    state = execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).trim();
  } catch {
    return;
  }
  if (!state.startsWith("Z")) process.kill(pid, "SIGKILL");
  assert.match(state, /^Z/u);
});
