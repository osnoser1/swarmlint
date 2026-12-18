import assert from "node:assert/strict";
import { once } from "node:events";
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
  renameSync,
  readdirSync,
  statSync,
  readFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { shellQuote } from "../shared/output.ts";
import {
  execFileSync,
  inspectGit,
  inspectGithub,
  inspectRemote,
  pickGit,
  pickProgram,
  testGitPath,
  withTestGit,
  spawn,
} from "../test/worktree-process.ts";
import type { Observation, Pull } from "./forge.ts";
import type { Options } from "./gate.ts";
import {
  gitProgram,
  requireProgram,
  resolveProgram,
  withGitSelection,
  type ResolvedProgram,
} from "./git-program.ts";
import { inspectGit as readWithProgram, remoteCommand } from "./git.ts";
import { inventory } from "./inventory.ts";

const pending = "inspection-incomplete";
// The CLI scans real processes. On a host where another mount namespace shows
// the fixture's filesystem and a root process is unreadable, the process gate
// keeps every checkout. These tests reach the publication gate, so the CLI
// loads an idle, complete process view, as in-process tests do with processes.
const idle =
  "data:text/javascript," +
  encodeURIComponent(
    "export const processObservation = () => () => ({ paths: [], complete: true });",
  );
const idleProcesses =
  "data:text/javascript," +
  encodeURIComponent(`import { registerHooks } from "node:module";
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "./observation.ts" && context.parentURL?.endsWith("/worktree/inventory.ts"))
      return { url: ${JSON.stringify(idle)}, shortCircuit: true };
    return next(specifier, context);
  },
});`);
const cliArgs = ["--import", idleProcesses, join(import.meta.dirname, "../cli.ts")];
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
    // Tree inspection runs first and treats fresh fixture files as recent activity.
    now: () => Date.now() + 48 * 3600 * 1000,
    // Ownership and process gates run before publication; these fixtures have neither.
    ownership: "none",
    processes: () => [],
    remoteLookup: async (cwd, args, timeout) => {
      commands.push(args);
      deadlines.push(timeout);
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
void test("WL-unreadable-git-identity keeps the selected Git for sparse index and transport inspection", async (t) => {
  const f = fixture(t);
  f.checkoutGit("checkout", "--detach", f.head);
  f.checkoutGit("sparse-checkout", "set", "--no-cone", "/included");
  delete f.options.remoteLookup;
  const first = join(f.root, "first");
  const second = join(f.root, "second");
  const original = process.env.PATH ?? "";
  const real = (await testGitPath()) ?? assert.fail("Git is required");
  for (const bin of [first, second]) {
    mkdirSync(bin);
    writeFileSync(
      join(bin, "git"),
      "#!/bin/sh\nprintf '%s\\n' \"$*\" >>" +
        shellQuote(join(bin, "calls")) +
        "\nexec " +
        shellQuote(real) +
        ' "$@"\n',
      { mode: 0o755 },
    );
  }
  process.env.PATH = first + ":" + original;
  try {
    const selected = (await testGitPath()) ?? assert.fail("Git is required");
    // The runner reads the running pass's Git. Changing PATH cannot move it.
    const rows = await inventory(f.options, (cwd, args, ceiling) => {
      if (args[0] === "worktree") process.env.PATH = second + ":" + original;
      return readWithProgram(requireProgram(pickGit()), cwd, args, ceiling);
    });
    assert.equal(rows.find(({ path }) => path === f.topic)?.reason, pending);
    const calls = readFileSync(join(first, "calls"), "utf8");
    assert.match(calls, /sparse-checkout check-rules/u);
    assert.match(calls, /config --null --name-only --list/u);
    assert.match(calls, /ls-remote --refs/u);
    assert.ok(
      calls.includes(shellQuote(selected) + " -c credential.interactive=false credential fill"),
    );
    assert.throws(() => readFileSync(join(second, "calls")), { code: "ENOENT" });
  } finally {
    process.env.PATH = original;
  }
});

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
  assert.match(next, /git -C \/ .*ls-remote --refs --heads --upload-pack=git-upload-pack -- /u);
  assert.ok(next.includes("credential.helper="));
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
  return remoteCommand([
    "ls-remote",
    "--refs",
    "--heads",
    "--upload-pack=git-upload-pack",
    "--",
    f.remote,
    "refs/heads/" + branch,
  ]);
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
  for (const response of ["{", "null", "{}", '[{"ref":"refs/heads/topic"}]', "[]"]) {
    f.options.forge = github(
      repository,
      500,
      10,
      () => 100,
      async (args) => {
        if (args[0] === "pr") return JSON.stringify([row]);
        if (args[3]?.includes("matching-refs") === true) return response;
        return JSON.stringify({ ref: "refs/pull/8/head", object: target });
      },
    );
    assert.equal(await f.reason(), "unknown-pr");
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
  f.options.forge.lookup = () => ({
    ...f.observation,
    upstream: "unknown",
    next: "git ls-remote https://" + "fixture:dummy" + "@example.org/project",
  });
  assert.doesNotMatch((await f.row()).next, /fixture:dummy/u);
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
  writeFileSync(
    join(f.root, ".gitconfig"),
    "[credential]\n helper = " +
      join(f.root, "helper") +
      "\n[core]\n askPass = " +
      join(f.root, "askpass") +
      "\n",
  );
  f.main("remote", "set-url", "origin", "fixture::repo");
  f.options.trustedRemotes = new Map([["origin", "fixture::repo"]]);
  assert.equal(await f.reason(), "unpublished-commit");
  assert.equal(readFileSync(marker, "utf8"), "helper\n");
});
void test("WL-detached-trusted-remote timeout kills a forked transport", async (t) => {
  const f = fixture(t);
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
  await assert.rejects(() => inspectRemote(f.repo, ["ls-remote", "stall::repo"], 500), /deadline/u);
  const remaining = schedule.mock.calls.at(-1)?.arguments[1];
  assert.ok(typeof remaining === "number" && remaining > 0 && remaining <= 500);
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

// The lookup reads neither repository nor global configuration.
for (const scope of ["local", "global"]) {
  void test(
    "WL-detached-untrusted-remote ignores a remote named after the allowed URL in " +
      scope +
      " config",
    async (t) => {
      const f = fixture(t);
      f.checkoutGit("switch", "--detach");
      f.checkoutGit("commit", "--allow-empty", "-m", "unpublished");
      const x = f.checkoutGit("rev-parse", "HEAD");
      const url = "file://" + f.remote;
      f.main("remote", "set-url", "origin", url);
      f.main("branch", "forged", x);
      f.main("update-ref", "refs/remotes/origin/forged", x);
      if (scope === "local") f.main("config", "remote." + url + ".url", f.repo);
      else f.main("config", "--file", join(f.root, ".gitconfig"), "remote." + url + ".url", f.repo);
      f.options.trustedRemotes = new Map([["origin", url]]);
      assert.throws(() => f.server("cat-file", "-e", x));
      assert.equal(await f.reason(), "unpublished-commit");
      assert.equal(f.commands.filter((a) => a.includes("ls-remote")).length, 1);
    },
  );
}
for (const status of [200, 401]) {
  void test("WL-detached-trusted-remote get-only helper HTTP " + status, async (t) => {
    const f = fixture(t);
    f.checkoutGit("switch", "--detach");
    let authenticated = false;
    const server = createServer((req, res) => {
      if (req.headers.authorization !== undefined) authenticated = true;
      if (!authenticated || status === 401) {
        res.writeHead(401, { "WWW-Authenticate": 'Basic realm="fixture"' });
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end(f.head + "\trefs/heads/topic\n");
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => {
      server.close();
    });
    const address = server.address();
    assert.ok(address !== null && typeof address !== "string");
    const host = "127.0.0.1:" + address.port,
      url = "http://" + host + "/repo";
    process.env.NO_PROXY = "127.0.0.1";
    process.env.no_proxy = "127.0.0.1";
    const file = join(f.root, ".git-credentials"),
      log = join(f.root, "actions");
    writeFileSync(file, "http://" + "fixture:dummy" + "@" + host + "\n", { mode: 0o600 });
    const helper = join(f.root, "record");
    writeFileSync(helper, '#!/bin/sh\necho "$1" >> "' + log + '"\n', { mode: 0o755 });
    writeFileSync(
      join(f.root, ".gitconfig"),
      "[credential]\n helper = " + helper + "\n helper = store\n",
    );
    const before = readFileSync(file),
      stat = statSync(file, { bigint: true });
    f.main("remote", "set-url", "origin", url);
    f.options.trustedRemotes = new Map([["origin", url]]);
    const result = await f.reason();
    assert.equal(authenticated, true);
    assert.deepEqual(readFileSync(file), before);
    assert.equal(statSync(file, { bigint: true }).ino, stat.ino);
    assert.equal(statSync(file, { bigint: true }).mtimeNs, stat.mtimeNs);
    assert.equal(readFileSync(log, "utf8"), "get\n");
    assert.equal(result, status === 200 ? pending : "unpublished-commit");
  });
}

void test("WL-detached-trusted-remote deadline with an escaped stdout writer", async (t) => {
  const f = fixture(t);
  const marker = join(f.root, "writer");
  process.env.PATH = f.root + ":" + process.env.PATH;
  writeFileSync(
    join(f.root, "git"),
    `#!${process.execPath}
const {spawn}=require("node:child_process");
const child=spawn("sleep",["5"],{detached:true,stdio:["ignore","inherit","ignore"]});
require("node:fs").writeFileSync(${JSON.stringify(marker)},String(child.pid));
`,
    { mode: 0o755 },
  );
  try {
    await assert.rejects(
      () => inspectRemote("/", ["ls-remote", "--refs", f.remote], 600),
      /deadline/u,
    );
    // The escaped writer must still be alive when the transport rejects.
    const writer = readFileSync(marker, "utf8");
    assert.doesNotMatch(
      execFileSync("ps", ["-o", "stat=", "-p", writer], { encoding: "utf8" }).trim(),
      /^Z/u,
    );
  } finally {
    const pid = Number(readFileSync(marker, "utf8"));
    assert.ok(pid > 1);
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
});
void test("publication rejects URL userinfo without echoing it", async (t) => {
  const { parseOptions } = await import("../tools/worktree.ts");
  const f = fixture(t);
  f.checkoutGit("switch", "--detach");
  for (const user of ["fixture", "fixture:dummy", ":dummy", "fixture%40name:dummy"]) {
    const url = "https://" + user + "@example.org/project";
    assert.throws(
      () => parseOptions(["--trusted-remote", "mirror=" + url]),
      (err: unknown) => {
        const message = String(err) + " " + JSON.stringify(err);
        assert.match(message, /mirror/u);
        assert.match(message, /credential helper/u);
        assert.ok(!message.includes(user + "@"));
        assert.ok(!message.includes("example.org"));
        return true;
      },
    );
    f.main("remote", "set-url", "origin", url);
    f.options.trustedRemotes = new Map([["origin", url]]);
    let called = false;
    f.options.remoteLookup = async () => {
      called = true;
      throw new Error("unavailable");
    };
    assert.ok(!JSON.stringify(await f.row()).includes(url));
    assert.equal(called, false);
  }
});
void test("WL-detached-trusted-remote disables commit graphs on both ancestry checks", async (t) => {
  const f = fixture(t);
  f.checkoutGit("switch", "--detach");
  f.server("update-ref", "refs/heads/topic", f.base);
  assert.equal(await f.reason(), "unpublished-commit");
  for (const command of ["for-each-ref", "merge-base"]) {
    const args = f.commands.find(
      (a) =>
        a.includes(command) &&
        (command === "merge-base" || a.some((x) => x.startsWith("--contains="))),
    );
    assert.deepEqual(args?.slice(0, 2), ["-c", "core.commitGraph=false"]);
  }
});
void test("WL-incomplete-forge-response GitHub keeps the caller configuration and disables prompts", async (t) => {
  const f = fixture(t);
  writeFileSync(join(f.root, ".gitconfig"), "[fixture]\n value = ambient\n");
  await assert.rejects(() => inspectGit(f.repo, ["config", "--get", "fixture.value"]));
  process.env.XDG_CONFIG_HOME = join(f.root, "xdg");
  process.env.PATH = f.root + ":" + process.env.PATH;
  writeFileSync(
    join(f.root, "gh"),
    '#!/bin/sh\necho "$HOME:$XDG_CONFIG_HOME:$GH_PROMPT_DISABLED"\n',
    { mode: 0o755 },
  );
  assert.equal(
    (await inspectGithub(["version"], 2000)).trim(),
    f.root + ":" + join(f.root, "xdg") + ":1",
  );
});
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  void test("WL-incomplete-forge-response CLI stops transports on " + signal, async (t) => {
    const f = fixture(t);
    const marker = join(f.root, "group");
    writeFileSync(
      join(f.root, "gh"),
      `#!/bin/sh
echo $$ > "${marker}"
kill -${signal.slice(3)} "$PPID"
exec sleep 60
`,
      { mode: 0o755 },
    );
    const cli = spawn(
      process.execPath,
      [
        ...cliArgs,
        "worktree",
        "inventory",
        "--ownership",
        "none",
        "--min-idle-hours",
        "0",
        "--default-branch",
        "main",
        "--github-repo",
        repository,
      ],
      {
        cwd: f.repo,
        env: { ...process.env, PATH: f.root + ":" + process.env.PATH },
        stdio: "ignore",
        timeout: 5000,
      },
    );
    await once(cli, "exit");
    const pid = Number(readFileSync(marker, "utf8"));
    assert.ok(pid > 1);
    assert.equal(cli.signalCode, signal);
    let state = "";
    try {
      state = execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).trim();
    } catch {
      return;
    }
    if (!state.startsWith("Z")) process.kill(pid, "SIGKILL");
    assert.match(state, /^Z/u);
  });
}
void test("WL-incomplete-forge-response rejects excess output and failed commands", async (t) => {
  const f = fixture(t);
  process.env.PATH = f.root + ":" + process.env.PATH;
  const path = join(f.root, "gh");
  writeFileSync(path, "#!/bin/sh\necho '[]'\nexit 1\n", { mode: 0o755 });
  await assert.rejects(() => inspectGithub(["version"], 2000), /failed/u);
  writeFileSync(path, "#!/bin/sh\nexec head -c 16777217 /dev/zero\n");
  await assert.rejects(() => inspectGithub(["version"], 5000), /failed/u);
});
void test("WL-detached-trusted-remote keeps relative URLs anchored to the original repository", async (t) => {
  const f = fixture(t);
  f.checkoutGit("switch", "--detach");
  f.main("remote", "set-url", "origin", "../server");
  f.options.trustedRemotes = new Map([["origin", "../server"]]);
  assert.equal(await f.reason(), pending);
  assert.equal(f.commands.find((args) => args.includes("ls-remote"))?.includes(f.remote), true);
});

void test("WL-detached-trusted-remote ignores a planted server below the top level", async (t) => {
  const f = fixture(t);
  f.checkoutGit("switch", "--detach");
  f.checkoutGit("commit", "--allow-empty", "-m", "only in the planted repository");
  const localHead = f.checkoutGit("rev-parse", "HEAD");
  const sub = join(f.repo, "sub");
  mkdirSync(sub);
  f.main("remote", "set-url", "origin", "../server");
  f.main("init", "--bare", "server");
  f.checkoutGit("push", join(f.repo, "server"), "HEAD:refs/heads/forged");
  f.main("update-ref", "refs/remotes/origin/forged", localHead);
  assert.throws(() => f.server("cat-file", "-e", localHead));

  const output = execFileSync(
    process.execPath,
    [
      ...cliArgs,
      "worktree",
      "inventory",
      "--ownership",
      "none",
      "--min-idle-hours",
      "0",
      "--json",
      "--default-branch",
      "main",
      "--trusted-remote",
      "origin=../server",
    ],
    { cwd: sub, encoding: "utf8" },
  );
  const { data } = JSON.parse(output) as { data: { path: string; reason: string; next: string }[] };
  const row = data.find((r) => r.path === f.topic);
  assert.equal(row?.reason, "unpublished-commit");
  assert.equal(row.next, lookup(f, "forged"));
});

for (const url of ["git@host:org/repo.git", "ssh://git@host/org/repo.git"]) {
  void test("WL-detached-trusted-remote accepts SSH " + url, async (t) => {
    const { parseOptions } = await import("../tools/worktree.ts");
    const f = fixture(t);
    f.checkoutGit("switch", "--detach");
    f.main("remote", "set-url", "origin", url);
    const options = parseOptions(["--trusted-remote", "origin=" + url]);
    assert.ok(options.trustedRemotes);
    f.options.trustedRemotes = options.trustedRemotes;
    f.options.remoteLookup = async () => Buffer.from(f.head + "\trefs/heads/topic\n");
    assert.equal(await f.reason(), pending);
    f.options.remoteLookup = async () => Buffer.alloc(0);
    assert.equal((await f.row()).next, lookup(f).replace(f.remote, url));
  });
}
void test("publication rejects URL passwords and HTTP or FTP tokens across schemes", async () => {
  const { parseOptions } = await import("../tools/worktree.ts");
  for (const prefix of [
    "http://",
    "HTTPS://",
    "ftp://",
    "ftps://",
    "ext::git-remote-https https://",
  ]) {
    assert.throws(
      () => parseOptions(["--trusted-remote", "origin=" + prefix + "fixture@host/repo"]),
      { nextAction: /credential helper/u },
    );
  }
  for (const scheme of ["https", "ftps", "ssh", "git", "custom"]) {
    assert.throws(
      () =>
        parseOptions(["--trusted-remote", "origin=" + scheme + "://" + "u:p%40ss" + "@host/repo"]),
      { nextAction: /credential helper/u },
    );
  }
});
// Checkout isolation (for example XDG_CONFIG_HOME=/dev/null) must not reach the
// transport: its nested credential fill reads the caller's XDG configuration.
void test("WL-detached-trusted-remote keeps the caller's XDG credential helpers", async (t) => {
  const f = fixture(t);
  f.checkoutGit("switch", "--detach");
  const marker = join(f.root, "transport");
  const original = process.env.PATH;
  t.after(() => {
    process.env.PATH = original;
  });
  process.env.PATH = f.root + ":" + original;
  writeFileSync(
    join(f.root, "git-remote-fixture"),
    `#!/bin/sh
echo "$GIT_TERMINAL_PROMPT|$GIT_ASKPASS|$SSH_ASKPASS|$SSH_ASKPASS_REQUIRE|$GIT_SSH_COMMAND|$GIT_CONFIG_GLOBAL|$GIT_CONFIG_NOSYSTEM|$XDG_CONFIG_HOME" >> "${marker}"
printf 'protocol=https\\nhost=example.org\\n\\n' | git credential fill >/dev/null
exit 1
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(f.root, "helper"),
    '#!/bin/sh\necho "helper $1" >> "' + marker + '"\nexit 1\n',
    {
      mode: 0o755,
    },
  );
  mkdirSync(join(f.root, "git"));
  writeFileSync(
    join(f.root, "git", "config"),
    "[credential]\n helper = " + join(f.root, "helper") + "\n",
  );
  f.main("remote", "set-url", "origin", "fixture::repo");
  f.options.trustedRemotes = new Map([["origin", "fixture::repo"]]);
  const row = await f.row();
  assert.equal(row.reason, "unpublished-commit");
  assert.equal(
    readFileSync(marker, "utf8"),
    "0|false|false|never|ssh -o BatchMode=yes -o UpdateHostKeys=no|/dev/null|1|" +
      f.root +
      "\nhelper get\n",
  );
  // The printed retry sets the same variables the transport received.
  assert.ok(
    row.next.startsWith(
      "GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=false SSH_ASKPASS=false SSH_ASKPASS_REQUIRE=never GIT_SSH_COMMAND='ssh -o BatchMode=yes -o UpdateHostKeys=no' GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 git -C / ",
    ),
  );
});
// The outer transport reads no configuration, so it always forwards the URL
// path. The nested fill keeps or drops it per the caller's useHttpPath.
for (const useHttpPath of [true, false]) {
  void test("WL-detached-trusted-remote credential.useHttpPath " + useHttpPath, async (t) => {
    const f = fixture(t);
    f.checkoutGit("switch", "--detach");
    const accepted = "Basic " + Buffer.from("fixture:" + "path-scoped").toString("base64");
    const server = createServer((req, res) => {
      if (req.headers.authorization !== accepted) {
        res.writeHead(401, { "WWW-Authenticate": 'Basic realm="fixture"' });
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end(f.head + "\trefs/heads/topic\n");
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => {
      server.close();
    });
    const address = server.address();
    assert.ok(address !== null && typeof address !== "string");
    const host = "127.0.0.1:" + address.port,
      url = "http://" + host + "/repo";
    process.env.NO_PROXY = "127.0.0.1";
    process.env.no_proxy = "127.0.0.1";
    const file = join(f.root, ".git-credentials");
    // Without useHttpPath the host-only entry is the right one.
    writeFileSync(
      file,
      useHttpPath
        ? "http://" +
            "fixture:other-path" +
            "@" +
            host +
            "/other\n" +
            "http://" +
            "fixture:path-scoped" +
            "@" +
            host +
            "/repo\n"
        : "http://" + "fixture:path-scoped" + "@" + host + "\n",
      { mode: 0o600 },
    );
    writeFileSync(
      join(f.root, ".gitconfig"),
      "[credential]\n" + (useHttpPath ? " useHttpPath = true\n" : "") + " helper = store\n",
    );
    const before = readFileSync(file);
    f.main("remote", "set-url", "origin", url);
    f.options.trustedRemotes = new Map([["origin", url]]);
    assert.equal(await f.reason(), pending);
    assert.deepEqual(readFileSync(file), before);
  });
}

// A descendant that leaves the process group can keep the output pipe open.
// The CLI must still exit at the lookup deadline.
void test("WL-detached-trusted-remote CLI exits at the deadline while an escaped writer keeps the output", async (t) => {
  const f = fixture(t);
  f.checkoutGit("switch", "--detach");
  const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  const marker = join(f.root, "escaped");
  const bin = join(f.root, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh
for a in "$@"; do if [ "$a" = ls-remote ]; then
  setsid sleep 60 &
  echo $! > "${marker}"
  sleep 60 &
  wait
  exit 1
fi; done
exec "${real}" "$@"
`,
    { mode: 0o755 },
  );
  // The fixture removes its directory before later after() hooks run, so
  // stop the writer inside the test.
  try {
    const output = execFileSync(
      process.execPath,
      [
        ...cliArgs,
        "worktree",
        "inventory",
        "--ownership",
        "none",
        "--min-idle-hours",
        "0",
        "--json",
        "--default-branch",
        "main",
        "--trusted-remote",
        "origin=" + f.remote,
        "--lookup-timeout-ms",
        "500",
      ],
      {
        cwd: f.repo,
        env: { ...process.env, PATH: bin + ":" + process.env.PATH },
        encoding: "utf8",
        timeout: 15000,
      },
    );
    const { data } = JSON.parse(output) as { data: { path: string; reason: string }[] };
    assert.equal(data.find((r) => r.path === f.topic)?.reason, "unpublished-commit");
    // The writer outlives the CLI: only the pipe was released, not awaited.
    assert.doesNotMatch(
      execFileSync("ps", ["-o", "stat=", "-p", readFileSync(marker, "utf8").trim()], {
        encoding: "utf8",
      }).trim(),
      /^Z/u,
    );
  } finally {
    try {
      process.kill(Number(readFileSync(marker, "utf8")), "SIGKILL");
    } catch {
      /* already gone */
    }
  }
});
void test("WL-detached-trusted-remote reaps the transport group when the leader exits", async (t) => {
  const f = fixture(t);
  const marker = join(f.root, "member");
  const bin = join(f.root, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh
sleep 60 >/dev/null 2>&1 &
echo $! > "${marker}"
printf '${f.head}\trefs/heads/topic\n'
`,
    { mode: 0o755 },
  );
  const original = process.env.PATH;
  t.after(() => {
    process.env.PATH = original;
  });
  process.env.PATH = bin + ":" + original;
  await assert.rejects(inspectRemote("/", ["ls-remote", f.remote], 5000), /failed/u);
  process.env.PATH = original;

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

void test("WL-detached-trusted-remote preserves traversal after a symlink", async (t) => {
  const { symlinkSync } = await import("node:fs");
  const f = fixture(t);
  f.checkoutGit("switch", "--detach");
  f.checkoutGit("commit", "--allow-empty", "-m", "unpublished");
  const x = f.checkoutGit("rev-parse", "HEAD");
  f.main("init", "--bare", "server");
  f.checkoutGit("push", join(f.repo, "server"), "HEAD:refs/heads/topic");
  f.main("update-ref", "refs/remotes/origin/topic", x);
  assert.throws(() => f.server("cat-file", "-e", x));
  mkdirSync(join(f.root, "dir"));
  symlinkSync("../dir", join(f.repo, "link"));
  for (const url of ["link/../server", f.repo + "/link/../server", "missing/../server"]) {
    f.main("remote", "set-url", "origin", url);
    f.options.trustedRemotes = new Map([["origin", url]]);
    assert.equal(await f.reason(), "unpublished-commit");
  }
});

void test("WL-local-only-commit keeps unreadable worktree refs and subdirectories", async (t) => {
  const { chmodSync } = await import("node:fs");
  const f = fixture(t);
  f.checkoutGit("switch", "--detach");
  const x = f.checkoutGit("commit-tree", f.head + "^{tree}", "-p", f.head, "-m", "private");
  f.checkoutGit("update-ref", "refs/worktree/sub/save", x);
  const dir = join(f.checkoutGit("rev-parse", "--absolute-git-dir"), "refs/worktree/sub");
  for (const path of [dir, join(dir, "save")]) {
    const mode = statSync(path).mode;
    chmodSync(path, 0);
    try {
      const row = await f.row();
      if (path === dir) {
        // The tree walk reads the admin directory before this gate runs.
        assert.equal(row.reason, "inspection-incomplete");
        assert.match(row.next, /worktree inventory/u);
      } else assert.equal(row.reason, "unpublished-commit");
    } finally {
      chmodSync(path, mode);
    }
  }
});

void test("WL-local-only-commit keeps a symlinked worktree ref", async (t) => {
  const { symlinkSync } = await import("node:fs");
  const f = fixture(t);
  f.checkoutGit("switch", "--detach");
  const refs = join(f.checkoutGit("rev-parse", "--absolute-git-dir"), "refs/worktree");
  mkdirSync(refs, { recursive: true });
  writeFileSync(join(f.root, "outside"), f.head + "\n");
  assert.notEqual(await f.reason(), "unpublished-commit");
  symlinkSync(join(f.root, "outside"), join(refs, "link"));
  assert.match(f.checkoutGit("for-each-ref", "refs/worktree/"), /refs\/worktree\/link/);
  assert.equal(await f.reason(), "unpublished-commit");
});

void test("WL-protected-checkout retry keeps the publication flags", (t) => {
  const f = fixture(t);
  const detached = join(f.root, "detached");
  f.main("worktree", "add", "--detach", detached, f.head);
  const bin = join(f.root, "bin");
  mkdirSync(bin);
  const cli = [process.execPath, ...cliArgs].map(shellQuote);
  writeFileSync(join(bin, "swarmready"), "#!/bin/sh\nexec " + cli.join(" ") + ' "$@"\n', {
    mode: 0o755,
  });
  // The open PR arrives after 2 s, so only the 500 ms bound reports unknown-pr.
  const open = {
    number: 7,
    state: "OPEN",
    headRefOid: f.head,
    headRefName: "topic",
    headRepository: { name: "project" },
    headRepositoryOwner: { login: "org" },
    labels: [],
  };
  writeFileSync(join(bin, "gh"), "#!/bin/sh\nsleep 2\necho '" + JSON.stringify([open]) + "'\n", {
    mode: 0o755,
  });
  const env = { ...process.env, PATH: bin + ":" + process.env.PATH };
  const rows = (file: string, args: string[], cwd: string) =>
    (
      JSON.parse(execFileSync(file, args, { cwd, env, encoding: "utf8", timeout: 15000 })) as {
        data: { path: string; reason: string; next: string }[];
      }
    ).data;
  const first = rows(
    "swarmready",
    [
      "worktree",
      "inventory",
      "--ownership",
      "none",
      "--json",
      "--min-idle-hours",
      "0",
      "--default-branch",
      "main",
      "--github-repo",
      repository,
      "--trusted-remote",
      "origin=" + f.remote,
      "--lookup-timeout-ms",
      "500",
    ],
    f.topic,
  );
  const retry = first.find((r) => r.path === f.topic);
  assert.equal(retry?.reason, "invoking-checkout");
  for (const flag of [
    "--trusted-remote " + shellQuote("origin=" + f.remote),
    "--github-repo " + repository,
    "--forge-max-age-ms 60000",
    "--lookup-timeout-ms 500",
  ])
    assert.ok(retry.next.includes(flag), flag);
  const again = rows("sh", ["-c", retry.next], f.root);
  // The forge lookup ran under the original bound.
  const topic = again.find((r) => r.path === f.topic);
  assert.equal(topic?.reason, "unknown-pr");
  assert.match(topic.next, /^gh pr list --repo org\/project /u);
  // The trusted remote advertised the detached commit.
  const row = again.find((r) => r.path === detached);
  assert.equal(row?.reason, pending);
  assert.equal(row.next, "swarmready worktree contract --json");
});

void test("WL-incomplete-forge-response keeps a partial open PR next to a terminal match", async (t) => {
  const f = fixture(t);
  const { github } = await import("./forge.ts");
  const row = {
    number: 7,
    state: "MERGED",
    headRefOid: f.head,
    headRefName: "topic",
    headRepository: { name: "project" },
    headRepositoryOwner: { login: "org" },
    labels: [],
  };
  for (const partial of [
    { headRepositoryOwner: null },
    { headRepository: null },
    { headRepository: null, headRepositoryOwner: null },
  ]) {
    f.options.forge = github(
      repository,
      500,
      10,
      () => 100,
      async (args) =>
        JSON.stringify(
          args[0] === "pr"
            ? [row, { ...row, number: 8, state: "OPEN", ...partial }]
            : [{ ref: "refs/heads/topic", object: { type: "commit", sha: f.head } }],
        ),
    );
    assert.equal(await f.reason(), "unknown-pr");
  }
});

void test("WL-incomplete-forge-response keeps a terminal PR without both identity fields null", async (t) => {
  const f = fixture(t);
  const { github } = await import("./forge.ts");
  const row = {
    number: 7,
    state: "MERGED",
    headRefOid: f.head,
    headRefName: "topic",
    headRepository: { name: "project" },
    headRepositoryOwner: { login: "org" },
    labels: [],
  };
  // Only a terminal row with both fields explicitly null is a deleted fork.
  for (const partial of [
    { headRepositoryOwner: null },
    { headRepository: null },
    { headRepository: undefined, headRepositoryOwner: undefined },
  ]) {
    f.options.forge = github(
      repository,
      500,
      10,
      () => 100,
      async (args) =>
        JSON.stringify(
          args[0] === "pr"
            ? [row, { ...row, number: 8, state: "CLOSED", ...partial }]
            : [{ ref: "refs/heads/topic", object: { type: "commit", sha: f.head } }],
        ),
    );
    assert.equal(await f.reason(), "unknown-pr");
  }
});

void test("WL-untracked-files inventory ignores a second Git on PATH after selection", async (t) => {
  const f = fixture(t);
  const original = process.env.PATH ?? "";
  const marker = join(f.root, "called");
  writeFileSync(join(f.topic, "untracked"), "keep");
  writeFileSync(join(f.root, "git"), "#!/bin/sh\n: > " + shellQuote(marker) + "\nexit 1\n", {
    mode: 0o755,
  });
  try {
    const rows = await inventory({
      ...f.options,
      get repo() {
        process.env.PATH = f.root + ":" + original;
        return f.repo;
      },
    });
    assert.equal(rows.find(({ path }) => path === f.topic)?.reason, "untracked-files");
    assert.throws(() => readFileSync(marker), { code: "ENOENT" });
  } finally {
    process.env.PATH = original;
  }
});

void test("a cast cannot issue a Git program", async () => {
  await assert.rejects(
    () => readWithProgram("git" as unknown as ResolvedProgram, "/", ["--version"]),
    /resolver-issued/u,
  );
});

void test("copying a resolved program does not copy its registration", async () => {
  await withTestGit(async (git) => {
    const copy = { ...requireProgram(git) };
    await assert.rejects(() => readWithProgram(copy, "/", ["--version"]), /resolver-issued/u);
  });
});

void test("resolver freezes the issued handle", async () => {
  assert.ok(await withTestGit((git) => Object.isFrozen(requireProgram(git))));
});

void test("WL-untracked-files aliases and duplicate modules share the pass selection", async (t) => {
  const f = fixture(t);
  const original = process.env.PATH ?? "";
  const duplicate = (await import(
    new URL("./git-program.ts?second", import.meta.url).href
  )) as typeof import("./git-program.ts");
  assert.notEqual(duplicate.gitProgram, gitProgram);
  const alias = gitProgram;
  const marker = join(f.root, "called");
  writeFileSync(join(f.topic, "untracked"), "keep");
  writeFileSync(join(f.root, "git"), "#!/bin/sh\n: > " + shellQuote(marker) + "\nexit 1\n", {
    mode: 0o755,
  });
  try {
    const rows = await inventory({
      ...f.options,
      get repo() {
        const first = requireProgram(gitProgram());
        process.env.PATH = f.root + ":" + original;
        assert.equal(alias(), first);
        assert.equal(pickGit(), first);
        assert.equal(duplicate.gitProgram(), first);
        assert.throws(() => duplicate.resolveProgram("git"), /inventory/u);
        return f.repo;
      },
    });
    assert.equal(rows.find(({ path }) => path === f.topic)?.reason, "untracked-files");
    assert.throws(() => readFileSync(marker), { code: "ENOENT" });
  } finally {
    process.env.PATH = original;
  }
});

const alias = resolveProgram;
for (const [name, resolve] of Object.entries({
  direct: resolveProgram,
  alias,
  reexport: pickProgram,
})) {
  void test("rejects a second Git lookup via " + name, async () => {
    const selected = (await testGitPath()) ?? assert.fail("Git is required");
    assert.throws(() => resolve("git"), /inventory/u);
    assert.throws(() => resolve("git"), /inventory/u);
    assert.throws(() => resolve(selected), /inventory/u);
  });
}

void test("overlapping Git selections preserve both confirmed and unconfirmed results", async () => {
  const original = process.env.PATH ?? "";
  try {
    const confirmed = withGitSelection(async () => {
      const selected = requireProgram(gitProgram());
      await Promise.resolve();
      assert.equal(pickGit(), selected);
    });
    process.env.PATH = ".";
    const unconfirmed = withGitSelection(async () => {
      assert.equal(gitProgram(), undefined);
      await Promise.resolve();
      await assert.rejects(withGitSelection(pickGit), /one Git selection per pass/u);
    });
    process.env.PATH = original;
    await Promise.all([confirmed, unconfirmed]);
    assert.equal(pickGit(), undefined);
  } finally {
    process.env.PATH = original;
  }
});
