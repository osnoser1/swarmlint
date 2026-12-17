import { lstatSync, realpathSync } from "node:fs";
import { get } from "node:http";
import { join } from "node:path";

export function runtimeSockets(env: NodeJS.ProcessEnv): string[] {
  const paths = ["/var/run/docker.sock", "/run/podman/podman.sock"];
  const dir = env.XDG_RUNTIME_DIR;
  if (dir !== undefined && dir !== "")
    paths.push(join(dir, "docker.sock"), join(dir, "podman/podman.sock"));
  for (const host of [env.DOCKER_HOST, env.CONTAINER_HOST]) {
    if (host === undefined || host === "") continue;
    if (!host.startsWith("unix:///")) throw new Error("Expected a local runtime socket");
    paths.push(host.slice(7));
  }
  return [...new Set(paths)];
}

// The process worker's deadline covers connect, response, and realpath together.
function query(socketPath: string, path: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const request = get({ socketPath, path, agent: false }, (response) => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("error", reject);
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > 16 * 1024 * 1024) response.destroy(new Error("Runtime response too large"));
        else chunks.push(chunk);
      });
      response.on("end", () => {
        try {
          if (response.statusCode !== 200) throw new Error("Runtime inspection failed");
          resolve(
            JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))),
          );
        } catch (error) {
          reject(error);
        }
      });
    });
    request.on("error", reject);
  });
}

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected runtime object");
  return value as Record<string, unknown>;
}
function name(value: unknown) {
  if (typeof value !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/u.test(value))
    throw new Error("Invalid runtime ID");
  return value;
}
function canonical(value: unknown) {
  if (typeof value !== "string" || !value.startsWith("/"))
    throw new Error("Expected absolute mount path");
  return realpathSync.native(value);
}
async function volume(socket: string, mount: Record<string, unknown>) {
  const { Driver, Options } = object(await query(socket, "/volumes/" + name(mount.Name)));
  name(Driver);
  const options = Options === null || Options === undefined ? {} : object(Options);
  if (Driver === "local" && options.o !== undefined) {
    if (typeof options.o !== "string") throw new Error("Invalid volume options");
    if (options.o.split(",").some((flag) => flag === "bind" || flag === "rbind"))
      return canonical(options.device);
  }
  return canonical(object(await query(socket, "/info")).DockerRootDir);
}
function socketError(socket: string, error: unknown): Error {
  const err = error as NodeJS.ErrnoException;
  const message =
    typeof err.code === "string" && err.code !== ""
      ? "container runtime socket " + socket + " not accessible (" + err.code + ")"
      : "container runtime socket " +
        socket +
        ": " +
        (error instanceof Error ? error.message : String(error));
  return Object.assign(
    new Error(message, { cause: error }),
    err.code !== undefined ? { code: err.code } : {},
  );
}
export async function containerMounts(sockets: string[]): Promise<(target: string) => boolean> {
  const sources = new Set<string>();
  for (const socket of sockets) {
    if (!socket.startsWith("/") || Buffer.byteLength(socket) > 107)
      throw new Error("Invalid runtime socket");
    try {
      lstatSync(socket);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw socketError(socket, error);
    }
    try {
      const containers = await query(socket, "/containers/json");
      if (!Array.isArray(containers)) throw new Error("Missing container list");
      for (const container of containers) {
        const id = name(object(container).Id);
        const { Mounts } = object(await query(socket, "/containers/" + id + "/json"));
        if (!Array.isArray(Mounts)) throw new Error("Missing mount list");
        for (const value of Mounts) {
          const mount = object(value);
          if (mount.Type === "bind") sources.add(canonical(mount.Source));
          else if (mount.Type === "volume") sources.add(await volume(socket, mount));
          else if (mount.Type !== "tmpfs") throw new Error("Unknown mount type");
        }
      }
    } catch (error) {
      throw socketError(socket, error);
    }
  }
  return (target: string) =>
    [...sources].some(
      (source) =>
        source === "/" ||
        source === target ||
        source.startsWith(target + "/") ||
        target.startsWith(source + "/"),
    );
}
