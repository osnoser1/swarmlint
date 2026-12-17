import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, symlinkSync, mkdirSync, realpathSync } from "node:fs";
import { createServer } from "node:http";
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
  await assert.rejects(containerMounts([socket]));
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
