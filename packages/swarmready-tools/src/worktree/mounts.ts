// mountinfo uses paths relative to the reader's root. Bind sources are
// identified by filesystem device and root, never by the source label.
interface Layer {
  key: string;
  path: string;
}
interface Mount {
  id: string;
  parent: string;
  device: string;
  root: string;
  point: string;
  type: string;
  source: string;
  // Stacked filesystems expose other directories. Opaque ones do not list them.
  stacked: boolean;
  layers: Layer[];
  opaque: boolean;
}
export type Table = Mount[];
function decode(s: string) {
  return s.replace(/\\([0-7]{3})/gu, (_match, octal: string) =>
    String.fromCharCode(Number.parseInt(octal, 8)),
  );
}
const layerKeys = ["lowerdir", "lowerdir+", "datadir+", "upperdir", "workdir"];
// Split on commas before decoding: the kernel prints a comma in a path as \054.
function overlay(options: string): Layer[] {
  const layers: Layer[] = [];
  for (const option of options.split(",")) {
    const eq = option.indexOf("=");
    const key = eq < 0 ? option : option.slice(0, eq);
    if (!key.includes("dir") || key === "redirect_dir") continue;
    if (eq < 0 || !layerKeys.includes(key)) {
      layers.push({ key, path: "" });
      continue;
    }
    const value = decode(option.slice(eq + 1));
    let path = "";
    for (let i = 0; i < value.length; i++) {
      const c = value[i];
      if (c === "\\") {
        i++;
        if (i === value.length) layers.push({ key, path: "" });
        else path += value[i];
      } else if (c === ":" && key === "lowerdir") {
        if (path !== "") layers.push({ key, path });
        path = "";
      } else path += c;
    }
    layers.push({ key, path });
  }
  return layers.length ? layers : [{ key: "lowerdir", path: "" }];
}
function fuse(type: string) {
  return type === "fuse" || type.startsWith("fuse.");
}
function stacking(type: string, source: string, options: string) {
  if (type === "overlay" || type === "overlayfs")
    return { stacked: true, layers: overlay(options), opaque: false };
  if (!fuse(type) && !["shiftfs", "ecryptfs", "aufs"].includes(type))
    return { stacked: false, layers: [], opaque: false };
  if (type !== "aufs" && source.startsWith("/"))
    return { stacked: true, layers: [{ key: "source", path: source }], opaque: false };
  // Without allow_other or allow_root, only the mounting user can use a FUSE mount.
  const shared = options.split(",").some((o) => o === "allow_other" || o === "allow_root");
  return { stacked: true, layers: [], opaque: !fuse(type) || shared };
}
// Allocation-free: matching calls this for every mount on every walk step.
function under(path: string, base: string) {
  return (
    base === "/" ||
    (path.startsWith(base) && (path.length === base.length || path[base.length] === "/"))
  );
}
function append(base: string, suffix: string) {
  return suffix === "" || suffix === "/" ? base : base === "/" ? suffix : base + suffix;
}
function suffix(path: string, base: string) {
  return base === "/" ? path : path.slice(base.length);
}
export function parseMounts(data: string, root = "/"): Table {
  const mounts: Table = [];
  const ids = new Set<string>();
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
      ids.has(id) ||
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
    ids.add(id);
    const decoded = decode(source);
    mounts.push({
      id,
      parent,
      device,
      root: decode(sourceRoot).replace(/\/\/deleted$/u, "") || "/",
      point: append(root, decode(point)),
      type,
      source: decoded,
      ...stacking(type, decoded, options),
    });
  }
  if (!mounts.length) throw new Error("Missing mountinfo");
  return mounts;
}

// Path resolution crosses the first mountpoint below the current mount. A mount
// stacked at the same point is a child of the mount it covers, so the walk ends
// at the top of each stack whatever the table order.
function resolver(table: Table) {
  const children = new Map<string, Mount[]>();
  const roots: Mount[] = [];
  const byId = new Map(table.map((m) => [m.id, m]));
  for (const m of table) {
    const parent = m.parent === m.id ? undefined : byId.get(m.parent);
    if (!parent) roots.push(m);
    // A child outside its parent's point cannot be crossed from it.
    else if (under(m.point, parent.point)) push(children, m.parent, m);
  }
  function pick(list: Mount[], path: string, deepest: boolean) {
    let best: Mount[] = [];
    for (const m of list) {
      if (!under(path, m.point)) continue;
      const order = best[0] === undefined ? 0 : m.point.length - best[0].point.length;
      if (best[0] === undefined || (deepest ? order > 0 : order < 0)) best = [m];
      else if (order === 0) best.push(m);
    }
    return best.length === 1 ? best[0] : best.length ? null : undefined;
  }
  return (path: string): Mount | undefined => {
    let current = pick(roots, path, true);
    for (let steps = 0; current; steps++) {
      if (steps > table.length) return undefined;
      const parent: Mount = current;
      const next = pick(children.get(parent.id) ?? [], path, false);
      if (next === undefined) return parent;
      current = next;
    }
    return undefined;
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
function push<T>(map: Map<string, T[]>, key: string, value: T) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}
// Reject . and .. when links cannot be followed. Missing paths return null.
export function lexical(path: string): string | null {
  if (path.split("/").some((p) => p === ".." || p === ".")) return null;
  return path.replace(/\/+/gu, "/").replace(/\/$/u, "") || "/";
}
export function nestedMount(table: Table, target: string, admin?: string): string | undefined {
  const targetPath = lexical(target) ?? target;
  const adminPath = admin === undefined ? undefined : (lexical(admin) ?? admin);
  return table.find(
    (m) =>
      (m.point !== targetPath && under(m.point, targetPath)) ||
      (adminPath !== undefined && under(m.point, adminPath)),
  )?.point;
}
export interface Match {
  nested?: string;
  container?: boolean;
  active: boolean;
  exposed: boolean;
  uncertain?: string;
}
const maxStackedHops = 8;
interface Key {
  device: string;
  root: string;
  home: boolean;
}
// Resolve layer paths once per pass. The same checkout can be visible in
// another namespace, including through an inherited descriptor. Table 0 is the
// inspector's. canonical(path, table) follows links in that table's namespace.
export function mountMatcher(
  tables: Table[],
  ancestors: Set<string>,
  canonical: (path: string, table: number) => string | null = lexical,
) {
  const own = tables[0] ?? [];
  const resolvers = tables.map(resolver);
  const resolveOwn = resolvers[0] ?? (() => undefined);
  const byDevice = new Map<string, Mount[]>();
  for (const table of tables) for (const m of table) push(byDevice, m.device, m);
  const unknown: Mount[] = [];
  const layers = new Map<string, { mount: Mount; root: string }[]>();
  // Every table that lists a layer resolves it in the inspector's namespace too.
  // null: the namespace cannot name the path; undefined: no usable mount.
  const located = new Map<string, { device: string; root: string } | null | undefined>();
  function at(raw: string, index: number) {
    const key = index + "\0" + raw;
    if (located.has(key)) return located.get(key);
    const path = canonical(raw, index);
    const base = path === null ? undefined : resolvers[index]?.(path);
    const result =
      path === null
        ? null
        : !base || !base.root.startsWith("/")
          ? undefined
          : { device: base.device, root: append(base.root, suffix(path, base.point)) };
    located.set(key, result);
    return result;
  }
  // Docker layers exist only in the host namespace. Keep a layer unless no namespace resolves it.
  function locate(raw: string, table: number) {
    if (!raw.startsWith("/")) return undefined;
    const found: { device: string; root: string }[] = [];
    for (const index of new Set([0, table])) {
      const place = at(raw, index);
      if (place === null) continue;
      if (place === undefined) return undefined;
      found.push(place);
    }
    return found.length ? found : undefined;
  }
  for (const [index, table] of tables.entries())
    for (const mount of table) {
      if (mount.opaque) unknown.push(mount);
      for (const { path } of mount.layers) {
        const found = locate(path, index);
        if (found === undefined) unknown.push(mount);
        else for (const { device, root } of found) push(layers, device, { mount, root });
      }
    }
  // Removing the checkout through a stacked mount deletes files in its upper
  // directory or FUSE source. Follow that chain in the inspector's namespace.
  function keys(m: Mount, path: string, depth: number): Key[] | string {
    const key = {
      device: m.device,
      root: append(m.root, suffix(path, m.point)),
      home: depth === 0,
    };
    if (!m.stacked) return [key];
    const overlayHome = m.type === "overlay" || m.type === "overlayfs";
    const backing = m.layers.filter((l) => l.key === (overlayHome ? "upperdir" : "source"));
    if (overlayHome && backing.length === 0) return [key];
    const raw = backing[0]?.path ?? "";
    if (backing.length !== 1 || m.type === "ecryptfs" || depth > 3 || !raw.startsWith("/"))
      return m.point;
    const base = canonical(raw, 0);
    if (base === null) return m.point;
    const full = append(base, key.root);
    const below = resolveOwn(full);
    if (!below || !below.root.startsWith("/")) return m.point;
    const more = keys(below, full, depth + 1);
    return typeof more === "string" ? more : [key, ...more];
  }
  return (target: string, id?: string, admin?: string): Match => {
    const home = id === undefined ? resolveOwn(target) : own.find((m) => m.id === id);
    if (!home || !home.root.startsWith("/") || !under(target, home.point))
      return { active: false, exposed: true, uncertain: target };
    const homeId = home.id;
    const ownMounts = new Set(own);
    // Only the checkout's own entry, by mount ID, is not another view of it.
    const self = (m: Mount) => m.id === homeId && ownMounts.has(m);
    if (nfs(home))
      for (const m of tables.flat())
        if (!self(m) && (m.device === home.device || (nfs(m) && m.source === home.source)))
          return { active: false, exposed: true, uncertain: m.point };
    const match: Match = { active: ancestors.has(target), exposed: false };
    // Removal descends into a nested mount and deletes its files.
    const nested = nestedMount(
      own,
      canonical(target, 0) ?? target,
      admin === undefined ? undefined : (canonical(admin, 0) ?? admin),
    );
    if (nested !== undefined) {
      match.exposed = true;
      match.nested = nested;
      match.uncertain = nested;
    }
    const chain = keys(home, target, 0);
    if (typeof chain === "string") {
      match.exposed = true;
      match.uncertain ??= chain;
    }
    function check(m: Mount, prefix: string | undefined, key: Key) {
      if (prefix === undefined) return;
      if (!(key.home && self(m)) && prefix !== target) match.exposed = true;
      if (ancestors.has(prefix)) match.active = true;
    }
    function opaque(m: Mount) {
      match.exposed = true;
      if (ancestors.has(m.point)) match.uncertain ??= m.point;
    }
    // A layer can itself be bound or used by another stacked mount.
    // Breadth-first traversal visits each device/root at its shortest depth.
    const queue = (typeof chain === "string" ? [] : chain).map((key) => ({ ...key, depth: 0 }));
    const seen = new Set(queue.map(({ device, root }) => device + "\0" + root));
    for (const key of queue) {
      for (const m of byDevice.get(key.device) ?? []) {
        if (!m.root.startsWith("/")) opaque(m);
        else check(m, translate(key.root, m.root, m.point), key);
      }
      for (const { mount, root } of layers.get(key.device) ?? []) {
        const sbPath = translate(key.root, root, "/");
        if (sbPath === undefined) continue;
        if (!mount.root.startsWith("/")) {
          match.uncertain ??= mount.point;
          match.exposed = true;
          continue;
        }
        const prefix = translate(sbPath, mount.root, mount.point);
        if (prefix === undefined) continue;
        const identity = mount.device + "\0" + sbPath;
        check(mount, prefix, key);
        if (seen.has(identity)) continue;
        const depth = key.depth + 1;
        if (depth === maxStackedHops) {
          match.uncertain ??= mount.point;
          match.exposed = true;
          continue;
        }
        seen.add(identity);
        queue.push({ device: mount.device, root: sbPath, home: false, depth });
      }
    }
    for (const m of unknown) opaque(m);
    return match;
  };
}
