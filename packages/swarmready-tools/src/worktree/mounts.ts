// mountinfo uses paths relative to the reader's root. Bind sources are
// identified by filesystem device and root, never by the source label.
interface Mount {
  device: string;
  root: string;
  point: string;
  type: string;
  source: string;
  layers: string[];
}
export type Table = Mount[];
function decode(s: string) {
  return s.replace(/\\([0-7]{3})/gu, (_match, octal: string) =>
    String.fromCharCode(Number.parseInt(octal, 8)),
  );
}
function overlay(options: string) {
  const layers: string[] = [];
  for (const option of options.split(",")) {
    const eq = option.indexOf("=");
    const key = eq < 0 ? option : option.slice(0, eq);
    if (!key.includes("dir")) continue;
    if (eq < 0 || !["lowerdir", "lowerdir+", "datadir+", "upperdir", "workdir"].includes(key)) {
      layers.push("");
      continue;
    }
    const value = decode(option.slice(eq + 1));
    let path = "";
    for (let i = 0; i < value.length; i++) {
      const c = value[i];
      if (c === "\\") {
        i++;
        if (i === value.length) layers.push("");
        else path += value[i];
      } else if (c === ":" && key === "lowerdir") {
        if (path !== "") layers.push(path);
        path = "";
      } else path += c;
    }
    layers.push(path);
  }
  return layers.length ? layers : [""];
}
function under(path: string, base: string) {
  return base === "/" || path === base || path.startsWith(base + "/");
}
function append(base: string, suffix: string) {
  return suffix === "" || suffix === "/" ? base : base === "/" ? suffix : base + suffix;
}
function suffix(path: string, base: string) {
  return base === "/" ? path : path.slice(base.length);
}
export function parseMounts(data: string, root = "/"): Table {
  const mounts: Table = [];
  for (const line of data.split("\n")) {
    if (!line) continue;
    const parts = line.split(" ");
    const [id, parent, device, sourceRoot, point, flags] = parts;
    const dash = parts.indexOf("-", 6);
    const type = parts[dash + 1],
      source = parts[dash + 2],
      options = parts[dash + 3];
    if (
      id === undefined ||
      id === "" ||
      parent === undefined ||
      parent === "" ||
      !/^\d+$/u.test(id) ||
      !/^\d+$/u.test(parent) ||
      device === undefined ||
      device === "" ||
      !/^\d+:\d+$/u.test(device) ||
      sourceRoot === undefined ||
      sourceRoot === "" ||
      point?.startsWith("/") !== true ||
      flags === undefined ||
      flags === "" ||
      dash < 6 ||
      type === undefined ||
      type === "" ||
      source === undefined ||
      source === "" ||
      options === undefined ||
      options === "" ||
      parts.length !== dash + 4
    )
      throw new Error("Invalid mountinfo entry");
    mounts.push({
      device,
      root: decode(sourceRoot).replace(/\/\/deleted$/u, "") || "/",
      point: append(root, decode(point)),
      type,
      source: decode(source),
      layers: type === "overlay" ? overlay(options) : [],
    });
  }
  if (!mounts.length) throw new Error("Missing mountinfo");
  return mounts;
}

function index(table: Table) {
  // Later entries shadow earlier mounts at the same point.
  const points = new Map(table.map((m) => [m.point, m]));
  return (name: string) => {
    let path = name;
    for (;;) {
      const m = points.get(path);
      if (m || path === "/") return m;
      path = path.slice(0, path.lastIndexOf("/")) || "/";
    }
  };
}
function translate(checkout: string, root: string, point: string) {
  if (under(checkout, root)) return append(point, suffix(checkout, root));
  if (under(root, checkout)) return point;
  return undefined;
}
function nfs(m: Mount) {
  return m.type === "nfs" || m.type === "nfs4";
}
export interface Match {
  active: boolean;
  exposed: boolean;
  uncertain?: string;
}
// Resolve layer paths once per pass. The same checkout can be visible in
// another namespace, including through an inherited descriptor.
export function mountMatcher(own: Table, tables: Table[], ancestors: Set<string>) {
  const visible = index(own);
  const mounts = tables.flat();
  const layers: { mount: Mount; device?: string; root?: string }[] = [];
  for (const table of tables) {
    const local = table === own ? visible : index(table);
    for (const mount of table) {
      for (const raw of mount.layers) {
        if (!raw.startsWith("/") || raw.split("/").some((p) => p === ".." || p === ".")) {
          layers.push({ mount });
          continue;
        }
        const path = raw.replace(/\/+/gu, "/").replace(/\/$/u, "") || "/";
        for (const base of new Set([visible(path), local(path)])) {
          if (!base || !base.root.startsWith("/")) layers.push({ mount });
          else
            layers.push({
              mount,
              device: base.device,
              root: append(base.root, suffix(path, base.point)),
            });
        }
      }
    }
  }
  return (target: string): Match => {
    const home = visible(target);
    if (!home || !home.root.startsWith("/"))
      return { active: false, exposed: true, uncertain: target };
    const checkout = append(home.root, suffix(target, home.point));
    const match: Match = { active: ancestors.has(target), exposed: false };
    function check(m: Mount, prefix: string | undefined) {
      if (prefix === undefined) return;
      if (m !== home && prefix !== target) match.exposed = true;
      if (ancestors.has(prefix)) match.active = true;
    }
    function unknown(m: Mount) {
      match.exposed = true;
      if (ancestors.has(m.point)) match.uncertain = m.point;
    }
    for (const m of mounts) {
      if (
        nfs(home) &&
        m !== home &&
        (m.device === home.device || (nfs(m) && m.source === home.source))
      )
        return { active: false, exposed: true, uncertain: m.point };
      if (m.device === home.device) {
        if (!m.root.startsWith("/")) unknown(m);
        else check(m, translate(checkout, m.root, m.point));
      }
    }
    for (const { mount, device, root } of layers) {
      if (root === undefined) unknown(mount);
      else if (device === home.device) check(mount, translate(checkout, root, mount.point));
    }
    return match;
  };
}
