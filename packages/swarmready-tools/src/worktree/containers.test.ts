import assert from "node:assert/strict";
import { once } from "node:events";
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

void test("WL-process-container-mount inspect Unix sockets and canonical sources", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rt-")));
  const socket = join(root, "docker.sock"),
    target = join(root, "work"),
    alias = join(root, "alias");
  mkdirSync(target);
  mkdirSync(join(target, "child"));
  mkdirSync(target + "2");
  symlinkSync(target, alias);
  let source = root;
  const server = createServer((req, res) =>
    res.end(
      JSON.stringify(
        req.url === "/containers/json"
          ? [{ Id: "abc" }]
          : { Mounts: [{ Type: "bind", Source: source }] },
      ),
    ),
  );
  t.after(() => {
    server.close();
    rmSync(root, { recursive: true, force: true });
  });
  server.listen(socket);
  await once(server, "listening");
  const { containerMounts } = await import("./containers.ts");
  for (source of [root, target, alias, join(target, "child"), target + "2"]) {
    const mounts = await containerMounts([join(root, "absent"), socket]);
    assert.equal(mounts(target), source !== target + "2");
  }
  source = join(root, "missing");
  await assert.rejects(containerMounts([socket]), (error: Error) => {
    assert.match(error.message, /bind source/u);
    assert.doesNotMatch(error.message, /not accessible/u);
    return true;
  });
});

void test("WL-process-container-mount a host-root bind exposes every checkout (#579)", async (t) => {
  // `-v /:/host` gives the container every path on the host, including
  // checkouts that share no prefix with the bind source text.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rt-")));
  const socket = join(root, "docker.sock");
  const server = createServer((req, res) =>
    res.end(
      JSON.stringify(
        req.url === "/containers/json"
          ? [{ Id: "abc" }]
          : { Mounts: [{ Type: "bind", Source: "/" }] },
      ),
    ),
  );
  t.after(() => {
    server.close();
    rmSync(root, { recursive: true, force: true });
  });
  server.listen(socket);
  await once(server, "listening");
  const { containerMounts } = await import("./containers.ts");
  const mounts = await containerMounts([socket]);
  for (const target of [join(root, "work"), join(root, "work", "nested"), "/srv/checkout"])
    assert.equal(mounts(target), true, target);
});

void test("WL-process-container-mount a host-root bind after another mount exposes every checkout (#621)", async (t) => {
  // Listing an unrelated bind before `{ Type: "bind", Source: "/" }` checks that
  // containerMounts inspects every mount and applies the host-root rule even
  // when a container has multiple mount sources.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rt-")));
  const socket = join(root, "docker.sock");
  const unrelated = join(root, "unrelated");
  mkdirSync(unrelated);
  const server = createServer((req, res) =>
    res.end(
      JSON.stringify(
        req.url === "/containers/json"
          ? [{ Id: "abc" }]
          : {
              Mounts: [
                { Type: "bind", Source: unrelated },
                { Type: "bind", Source: "/" },
              ],
            },
      ),
    ),
  );
  t.after(() => {
    server.close();
    rmSync(root, { recursive: true, force: true });
  });
  server.listen(socket);
  await once(server, "listening");
  const { containerMounts } = await import("./containers.ts");
  const mounts = await containerMounts([socket]);
  for (const target of [join(root, "work"), join(root, "work", "nested"), "/srv/checkout"])
    assert.equal(mounts(target), true, target);
});

void test("WL-process-container-mount a host-root bind first with other mount types and on a later container exposes every checkout (#621)", async (t) => {
  // Position-independence checks: `/` listed first alongside multiple binds,
  // tmpfs, and a volume; and `/` appearing only on a second container.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rt-")));
  const unrelated = join(root, "unrelated");
  const unrelated2 = join(root, "unrelated2");
  const dataRoot = join(root, "docker-data");
  mkdirSync(unrelated);
  mkdirSync(unrelated2);
  mkdirSync(dataRoot);
  const targets = [join(root, "work"), join(root, "work", "nested"), "/srv/checkout"];

  const firstSock = join(root, "first.sock");
  const firstServer = createServer((req, res) => {
    const data: Record<string, unknown> = {
      "/containers/json": [{ Id: "c1" }],
      "/containers/c1/json": {
        Mounts: [
          { Type: "bind", Source: "/" },
          { Type: "bind", Source: unrelated },
          { Type: "bind", Source: unrelated2 },
          { Type: "tmpfs" },
          { Type: "volume", Name: "cache", Source: "/unreadable" },
        ],
      },
      "/volumes/cache": { Driver: "local", Options: null },
      "/info": { DockerRootDir: dataRoot },
    };
    res.end(JSON.stringify(data[req.url ?? ""]));
  });

  const secondSock = join(root, "second.sock");
  const secondServer = createServer((req, res) => {
    const data: Record<string, unknown> = {
      "/containers/json": [{ Id: "first" }, { Id: "second" }],
      "/containers/first/json": { Mounts: [{ Type: "bind", Source: unrelated }] },
      "/containers/second/json": { Mounts: [{ Type: "bind", Source: "/" }] },
    };
    res.end(JSON.stringify(data[req.url ?? ""]));
  });

  t.after(() => {
    firstServer.close();
    secondServer.close();
    rmSync(root, { recursive: true, force: true });
  });
  firstServer.listen(firstSock);
  secondServer.listen(secondSock);
  await Promise.all([once(firstServer, "listening"), once(secondServer, "listening")]);

  const { containerMounts } = await import("./containers.ts");
  const firstMounts = await containerMounts([firstSock]);
  for (const target of targets) assert.equal(firstMounts(target), true, "first-pos: " + target);

  const secondMounts = await containerMounts([secondSock]);
  for (const target of targets) assert.equal(secondMounts(target), true, "second-ctr: " + target);
});

void test("WL-process-container-mount a bind on an earlier container is retained across later containers (#628)", async (t) => {
  // Listing the host-root bind on the first container followed by a container
  // without it pins inspecting every container and retaining sources across containers.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rt-")));
  const unrelated = join(root, "unrelated");
  mkdirSync(unrelated);
  const socket = join(root, "docker.sock");
  const server = createServer((req, res) => {
    const data: Record<string, unknown> = {
      "/containers/json": [{ Id: "first" }, { Id: "second" }],
      "/containers/first/json": { Mounts: [{ Type: "bind", Source: "/" }] },
      "/containers/second/json": { Mounts: [{ Type: "bind", Source: unrelated }] },
    };
    res.end(JSON.stringify(data[req.url ?? ""]));
  });
  t.after(() => {
    server.close();
    rmSync(root, { recursive: true, force: true });
  });
  server.listen(socket);
  await once(server, "listening");
  const { containerMounts } = await import("./containers.ts");
  const mounts = await containerMounts([socket]);
  for (const target of [join(root, "work"), join(root, "work", "nested"), "/srv/checkout"])
    assert.equal(mounts(target), true, target);
});

void test("WL-process-container-mount mounts from an earlier live socket are retained across later sockets (#628)", async (t) => {
  // Passing two live runtime sockets in one call where the first binds `/` and
  // the second does not pins accumulating sources across sockets without reset.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rt-")));
  const unrelated = join(root, "unrelated");
  mkdirSync(unrelated);
  const firstSock = join(root, "first.sock");
  const firstServer = createServer((req, res) =>
    res.end(
      JSON.stringify(
        req.url === "/containers/json"
          ? [{ Id: "c1" }]
          : { Mounts: [{ Type: "bind", Source: "/" }] },
      ),
    ),
  );
  const secondSock = join(root, "second.sock");
  const secondServer = createServer((req, res) =>
    res.end(
      JSON.stringify(
        req.url === "/containers/json"
          ? [{ Id: "c2" }]
          : { Mounts: [{ Type: "bind", Source: unrelated }] },
      ),
    ),
  );
  t.after(() => {
    firstServer.close();
    secondServer.close();
    rmSync(root, { recursive: true, force: true });
  });
  firstServer.listen(firstSock);
  secondServer.listen(secondSock);
  await Promise.all([once(firstServer, "listening"), once(secondServer, "listening")]);
  const { containerMounts } = await import("./containers.ts");
  const targets = [join(root, "work"), join(root, "work", "nested"), "/srv/checkout"];
  const mounts = await containerMounts([firstSock, secondSock]);
  for (const target of targets) assert.equal(mounts(target), true, "first-then-second: " + target);
  const reversed = await containerMounts([secondSock, firstSock]);
  for (const target of targets)
    assert.equal(reversed(target), true, "second-then-first: " + target);
});

void test("WL-process-container-mount a tmpfs mount before a bind does not stop mount inspection (#628)", async (t) => {
  // Listing `tmpfs` before the host-root bind pins continuing past `tmpfs`
  // entries instead of breaking out of the mount loop.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rt-")));
  const socket = join(root, "docker.sock");
  const server = createServer((req, res) =>
    res.end(
      JSON.stringify(
        req.url === "/containers/json"
          ? [{ Id: "c1" }]
          : {
              Mounts: [{ Type: "tmpfs" }, { Type: "bind", Source: "/" }],
            },
      ),
    ),
  );
  t.after(() => {
    server.close();
    rmSync(root, { recursive: true, force: true });
  });
  server.listen(socket);
  await once(server, "listening");
  const { containerMounts } = await import("./containers.ts");
  const mounts = await containerMounts([socket]);
  for (const target of [join(root, "work"), join(root, "work", "nested"), "/srv/checkout"])
    assert.equal(mounts(target), true, target);
});

void test("WL-process-runtime-sockets includes Unix overrides and rootless defaults", async () => {
  const { runtimeSockets } = await import("./containers.ts");
  assert.deepEqual(runtimeSockets({}), ["/var/run/docker.sock", "/run/podman/podman.sock"]);
  assert.deepEqual(
    runtimeSockets({
      XDG_RUNTIME_DIR: "/run/user/42",
      DOCKER_HOST: "unix:///docker",
      CONTAINER_HOST: "unix:///podman",
    }),
    [
      "/var/run/docker.sock",
      "/run/podman/podman.sock",
      "/run/user/42/docker.sock",
      "/run/user/42/podman/podman.sock",
      "/docker",
      "/podman",
    ],
  );
  for (const key of ["DOCKER_HOST", "CONTAINER_HOST"])
    assert.throws(() => runtimeSockets({ [key]: "tcp://example.invalid" }));
});

void test("WL-process-container-query-failed rejects missing data and refused sockets", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rt-")));
  const socket = join(root, "podman.sock");
  const server = createServer((_req, res) => res.end("[{}]"));
  t.after(() => {
    server.close();
    rmSync(root, { recursive: true, force: true });
  });
  server.listen(socket);
  await once(server, "listening");
  const { containerMounts } = await import("./containers.ts");
  await assert.rejects(containerMounts([socket]));
  await assert.rejects(containerMounts([socket + "/child"]));
  const link = join(root, "refused");
  symlinkSync(join(root, "gone"), link);
  await assert.rejects(containerMounts([link]));
  // Real stale Unix socket (ECONNREFUSED, kills M12).
  const live = join(root, "live.sock");
  const stale = join(root, "stale.sock");
  const netSrv = createNetServer();
  netSrv.listen(live);
  await once(netSrv, "listening");
  linkSync(live, stale);
  netSrv.close();
  await once(netSrv, "close");
  await assert.rejects(containerMounts([stale]), (error: NodeJS.ErrnoException) => {
    assert.equal(error.code, "ECONNREFUSED");
    assert.ok(error.message.includes(stale));
    assert.ok(error.message.includes("ECONNREFUSED"));
    return true;
  });
  // Unreadable Unix socket (EACCES, non-root only).
  if (process.getuid?.() !== 0) {
    const denied = join(root, "denied.sock");
    const deniedSrv = createServer((_req, res) => res.end("[]"));
    t.after(() => {
      try {
        chmodSync(denied, 0o600);
      } catch {
        // Already removed.
      }
      deniedSrv.close();
    });
    deniedSrv.listen(denied);
    await once(deniedSrv, "listening");
    chmodSync(denied, 0o000);
    await assert.rejects(containerMounts([denied]), (error: NodeJS.ErrnoException) => {
      assert.equal(error.code, "EACCES");
      assert.ok(error.message.includes(denied));
      assert.ok(error.message.includes("EACCES"));
      return true;
    });
    chmodSync(denied, 0o600);
  }
  // HTTP 500 with valid JSON body [] must still reject (kills M14).
  const errSock = join(root, "err500.sock");
  const errSrv = createServer((_req, res) => {
    res.statusCode = 500;
    res.end("[]");
  });
  t.after(() => errSrv.close());
  errSrv.listen(errSock);
  await once(errSrv, "listening");
  await assert.rejects(containerMounts([errSock]));
  // Oversized response (> 16 MiB) must reject (kills M17).
  const bigSock = join(root, "big.sock");
  const bigSrv = createServer((_req, res) => {
    const chunk = Buffer.alloc(1024 * 1024, 0x20);
    for (let i = 0; i < 17; i++) res.write(chunk);
    res.end("[]");
  });
  t.after(() => {
    bigSrv.closeAllConnections();
    bigSrv.close();
  });
  bigSrv.listen(bigSock);
  await once(bigSrv, "listening");
  await assert.rejects(containerMounts([bigSock]), /too large/u);
  // Non-JSON / truncated JSON body must never leak response fragments into diagnostics (O1).
  let rawBody: string | Buffer = "token=ghp_FAKEFAKE0123456789 not json";
  const badSock = join(root, "bad-body.sock");
  const badSrv = createServer((_req, res) => res.end(rawBody));
  t.after(() => badSrv.close());
  badSrv.listen(badSock);
  await once(badSrv, "listening");
  for (const body of [
    "token=ghp_FAKEFAKE0123456789 not json",
    '[{"Id":"c1","Env":["DB_PASSWORD=hunter2-FAKE"',
  ]) {
    rawBody = body;
    await assert.rejects(containerMounts([badSock]), (error: Error) => {
      assert.match(error.message, /invalid JSON response/u);
      assert.doesNotMatch(error.message, /token=|ghp_|DB_PASSWORD|hunter2/u);
      return true;
    });
  }
  // Invalid UTF-8 response must report encoding failure, not "not accessible" (O2).
  rawBody = Buffer.from([0x5b, 0xff, 0x5d]);
  await assert.rejects(containerMounts([badSock]), (error: Error) => {
    assert.match(error.message, /encoding/iu);
    assert.doesNotMatch(error.message, /not accessible/u);
    return true;
  });
});

void test("WL-process-container-volume checks local bind devices and runtime data roots", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rt-")));
  const socket = join(root, "podman.sock");
  let options: unknown = null;
  const server = createServer((req, res) => {
    const data: Record<string, unknown> = {
      "/containers/json": [{ Id: "abc" }],
      "/containers/abc/json": {
        Mounts: [{ Type: "volume", Name: "cache", Source: "/unreadable" }],
      },
      "/volumes/cache": { Driver: "local", Options: options },
      "/info": { DockerRootDir: root },
    };
    res.end(JSON.stringify(data[req.url ?? ""]));
  });
  t.after(() => {
    server.close();
    rmSync(root, { recursive: true, force: true });
  });
  server.listen(socket);
  await once(server, "listening");
  const { containerMounts } = await import("./containers.ts");
  const mounts = await containerMounts([socket]);
  assert.ok(mounts(root));
  assert.ok(!mounts(root + "2"));
  for (const o of ["rw,bind", "rbind"]) {
    options = { o, device: root };
    assert.ok((await containerMounts([socket]))(root));
    options = { o };
    await assert.rejects(containerMounts([socket]));
  }
  // Explicit empty Options object counts as a normal volume, while missing Options key keeps (B2).
  options = {};
  assert.ok((await containerMounts([socket]))(root));
  options = undefined;
  await assert.rejects(containerMounts([socket]));
});

void test(
  "WL-process-container-query-failed the supervised scan bounds a silent socket",
  { skip: process.platform !== "linux" },
  async (t) => {
    const { superviseProcess } = await import("./supervise-process.ts");
    const { runtimeProgram } = await import("./git-program.ts");
    const root = realpathSync(mkdtempSync(join(tmpdir(), "rt-")));
    const socket = join(root, "podman.sock");
    let queried = false;
    const server = createServer(() => {
      queried = true;
    });
    t.after(() => {
      server.closeAllConnections();
      server.close();
      rmSync(root, { recursive: true, force: true });
    });
    server.listen(socket);
    await once(server, "listening");
    const result = await superviseProcess(
      runtimeProgram(),
      [
        join(import.meta.dirname, "../cli.ts"),
        "--worktree-process-scan",
        "null",
        "--mounts",
        JSON.stringify([[], [socket]]),
        root,
      ],
      2000,
    );
    assert.equal(result, undefined);
    assert.ok(queried);
  },
);

void test(
  "WL-process-container-mount supervised scan checks target and admin overlaps and reports inaccessible socket (F4, F5, F6)",
  { skip: process.platform !== "linux" },
  async (t) => {
    const { superviseProcess } = await import("./supervise-process.ts");
    const { runtimeProgram } = await import("./git-program.ts");
    const { gate } = await import("./gates/checkout-process.ts");
    const root = realpathSync(mkdtempSync(join(tmpdir(), "rt-")));
    const target = join(root, "worktree");
    const admin = join(root, "repo-admin");
    const adminAlias = join(root, "admin-alias");
    mkdirSync(target);
    mkdirSync(admin);
    symlinkSync(admin, adminAlias);
    let source = target;
    const sock = join(root, "docker.sock");
    const server = createServer((req, res) =>
      res.end(
        JSON.stringify(
          req.url === "/containers/json"
            ? [{ Id: "c1" }]
            : { Mounts: [{ Type: "bind", Source: source }] },
        ),
      ),
    );
    t.after(() => {
      server.closeAllConnections();
      server.close();
      rmSync(root, { recursive: true, force: true });
    });
    server.listen(sock);
    await once(server, "listening");

    async function runScan(sockets: string[]) {
      const output = await superviseProcess(
        runtimeProgram(),
        [
          join(import.meta.dirname, "../cli.ts"),
          "--worktree-process-scan",
          "null",
          "--mounts",
          JSON.stringify([[admin], sockets]),
          target,
        ],
        5000,
      );
      assert.ok(output);
      return JSON.parse(output.toString()) as {
        complete: boolean;
        partial?: boolean;
        matches: ({
          active: boolean;
          exposed: boolean;
          container?: boolean;
          uncertain?: string;
        } | null)[];
      };
    }

    // 1. Container bind on target (kills M15).
    source = target;
    const targetScan = await runScan([sock]);
    assert.equal(targetScan.matches[0]?.container, true);
    assert.equal(targetScan.matches[0].exposed, true);
    const targetDecision = await gate.check(
      {
        entry: { path: target },
        target,
        admin,
        options: {},
        processes: async () => ({
          paths: [],
          complete: targetScan.complete,
          partial: targetScan.partial,
          match: () => {
            const m = targetScan.matches[0];
            assert.ok(m);
            return m;
          },
        }),
      } as never,
      { candidates: [{ target, admin } as never] },
    );
    assert.equal(targetDecision?.reason, "container-mount");

    // 2. Container bind on admin (via symlink) while target is elsewhere (F4).
    source = adminAlias;
    const adminScan = await runScan([sock]);
    assert.equal(adminScan.matches[0]?.container, true);
    assert.equal(adminScan.matches[0].exposed, true);

    // 3. Stale socket (ECONNREFUSED) surfaces socket path & code (kills M16, F6).
    const live = join(root, "live.sock");
    const stale = join(root, "stale.sock");
    const netSrv = createNetServer();
    netSrv.listen(live);
    await once(netSrv, "listening");
    linkSync(live, stale);
    netSrv.close();
    await once(netSrv, "close");
    const failedScan = await runScan([stale]);
    assert.equal(failedScan.partial, true);
    assert.equal(failedScan.complete, false);
    assert.ok(failedScan.matches[0]?.uncertain?.includes(stale) === true);
    assert.ok(failedScan.matches[0].uncertain.includes("ECONNREFUSED"));
    const failedDecision = await gate.check(
      {
        entry: { path: target },
        target,
        admin,
        options: {},
        processes: async () => ({
          paths: [],
          complete: failedScan.complete,
          partial: failedScan.partial,
          match: () => {
            const m = failedScan.matches[0];
            assert.ok(m);
            return m;
          },
        }),
      } as never,
      { candidates: [{ target, admin } as never] },
    );
    assert.equal(failedDecision?.reason, "unknown-checkout-process");
    assert.ok(failedDecision.next.includes(stale));
    assert.ok(failedDecision.next.includes("ECONNREFUSED"));

    // 4. Production processObservation() batch path forwards admin to the worker (kills R27).
    const { processObservation } = await import("./observation.ts");
    const batchView = await processObservation()([{ target, admin: "/proc" }]);
    assert.equal(batchView.match?.(target).nested, "/proc");
  },
);
