import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  copyFileSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  type BigIntStats,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

import { ToolError } from "../shared/index.ts";
import { SANITIZE_OR_OMIT } from "./guard/alternatives.ts";
import { cancelled, flush, present, refuse, subdir, type Probes } from "./layout.ts";
import { safe } from "./payload.ts";
import { locked } from "./reservation.ts";
import type { Inspection, EvidenceManifestV2, SensitivityPolicy, StoreConfig } from "./types.ts";

export interface Hooks extends Probes {
  onPointer?: (path: string) => void;
  onLinkClaim?: () => void;
  onExtractChunk?: () => void;
  link?: typeof linkSync;
  checkpoint?: (step: string) => void | Promise<void>;
}

export interface Dir {
  path: string;
  dev: bigint;
  ino: bigint;
}

function unsafe(path: string): never {
  refuse(
    "EVIDENCE_INVALID_INPUT",
    "Unsafe or changing input " + path + ".",
    "Submit stable regular files without symlinks or shared inodes, and close every writer before the producer resolves.",
  );
}

function checkIdentity(before: BigIntStats, after: BigIntStats, path: string) {
  if (
    before.dev !== after.dev ||
    before.ino !== after.ino ||
    before.size !== after.size ||
    before.mtimeNs !== after.mtimeNs
  )
    unsafe(path);
}

// Path calls resolve every parent, and O_NOFOLLOW guards only the last
// component. Recheck each walked directory before using a staged path.
export function checkChain(chain: readonly Dir[]): void {
  for (const dir of chain) {
    const info = lstatSync(dir.path, { bigint: true, throwIfNoEntry: false });
    if (info?.isDirectory() !== true || info.dev !== dir.dev || info.ino !== dir.ino)
      unsafe(dir.path);
  }
}

function checkUnreadableInput(path: string, code: string | undefined): void {
  if (code !== "EACCES" && code !== "ENAMETOOLONG") return;
  refuse(
    "EVIDENCE_INVALID_INPUT",
    "Unreadable input " + path + ".",
    code === "EACCES"
      ? "Pass readable files under directories you can read and traverse."
      : "Pass inputs with shorter names and paths.",
  );
}

function readInput<T>(path: string, read: () => T): T {
  try {
    return read();
  } catch (error) {
    checkUnreadableInput(path, (error as NodeJS.ErrnoException).code);
    throw error;
  }
}

export function inputStat(path: string): BigIntStats | undefined {
  return readInput(path, () => lstatSync(path, { bigint: true, throwIfNoEntry: false }));
}

function open(path: string, flags: number) {
  try {
    return openSync(path, flags);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "";
    if (code === "ELOOP" || code === "ENOTDIR") unsafe(path);
    checkUnreadableInput(path, code);
    throw error;
  }
}

/** Open a staged directory without following links and make it owner-writable. */
function enter(path: string, chain: readonly Dir[]): Dir[] {
  checkChain(chain);
  const fd = open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const info = fstatSync(fd, { bigint: true });
    const next = [...chain, { path, dev: info.dev, ino: info.ino }];
    checkChain(next);
    if ((info.mode & 0o777n) !== 0o700n) fchmodSync(fd, 0o700);
    return next;
  } finally {
    closeSync(fd);
  }
}

// With `chain`, the descriptor must name the file that the verified parents
// hold. `seal` makes a staged file read-only and durable; caller files stay
// untouched.
function read(
  path: string,
  info: BigIntStats,
  limit: number,
  consume: (chunk: Buffer) => void,
  chain?: readonly Dir[],
  seal = false,
) {
  if (!info.isFile()) unsafe(path);
  const fd = open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(fd, { bigint: true });
    checkIdentity(info, opened, path);
    if (chain) {
      checkChain(chain);
      checkIdentity(opened, lstatSync(path, { bigint: true }), path);
    }
    if (seal) fchmodSync(fd, 0o400);
    const stamp = fstatSync(fd, { bigint: true });
    const buffer = Buffer.alloc(65536);
    let bytes = 0;
    for (;;) {
      const n = readSync(fd, buffer, 0, buffer.length, null);
      if (!n) break;
      bytes += n;
      if (bytes > limit)
        refuse(
          "EVIDENCE_RUN_TOO_LARGE",
          "Run exceeds the byte cap.",
          "Reduce the input or set --max-bytes (API: maxBytes) within the configured ceiling.",
        );
      consume(buffer.subarray(0, n));
    }
    checkIdentity(info, fstatSync(fd, { bigint: true }), path);
    if (chain) checkChain(chain);
    checkIdentity(info, lstatSync(path, { bigint: true }), path);
    if (BigInt(bytes) !== info.size) unsafe(path);
    if (seal) {
      if (fstatSync(fd, { bigint: true }).ctimeNs !== stamp.ctimeNs) unsafe(path);
      fsyncSync(fd);
    }
    return { bytes, stamp };
  } finally {
    closeSync(fd);
  }
}

function validBlob(path: string, bytes: number, digest: string, verify: boolean) {
  const info = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (info?.isFile() !== true || info.size !== BigInt(bytes) || (info.mode & 0o7777n) !== 0o400n)
    return false;
  if (bytes > 1048576 && !verify) return true;
  const hash = createHash("sha256");
  read(path, info, bytes, (chunk) => hash.update(chunk));
  return hash.digest("hex") === digest;
}

function copy(source: string, target: string) {
  copyFileSync(source, target, constants.COPYFILE_EXCL);
  const fd = openSync(target, "r");
  try {
    fchmodSync(fd, 0o400);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function inside(path: string, parent: string) {
  return path === parent || path.startsWith(parent === "/" ? "/" : parent + "/");
}

function directory(path: string, info = lstatSync(path, { bigint: true })): Dir {
  if (!info.isDirectory()) unsafe(path);
  return { path, dev: info.dev, ino: info.ino };
}

/** Directories from `top` down to the parent of the relative `key`. */
function parents(top: Dir, key: string, info: (path: string) => BigIntStats): Dir[] {
  const chain = [top];
  let parent = top.path;
  for (const segment of key.split("/").slice(0, -1)) {
    parent = join(parent, segment);
    chain.push(directory(parent, info(parent)));
  }
  checkChain(chain);
  return chain;
}

/** Content check for one input: the guard and the byte cap, without staging. */
export type Screen = (
  key: string,
  source: string,
) => { update(chunk: Uint8Array): void; finish(): void };

/** Import entries stored at `path` with the bytes of `target`, resolved inside `root`. */
export interface Links {
  root: string;
  links: ReadonlyArray<{ path: string; target: string }>;
}

/**
 * Copy put inputs into fresh staging inodes at their base-relative paths. The
 * walk starts at the real path of `base`, and every source directory keeps its
 * recorded (dev, ino) until its files are copied. With `screen` and no `dir`,
 * read the same inputs through it instead of copying them.
 */
export async function importFiles(
  dir: string | undefined,
  paths: string[],
  limit: number,
  base: string,
  real: string,
  hooks: Hooks,
  links?: Links,
  screen?: Screen,
): Promise<Map<string, string>> {
  let remaining = limit;
  const sources = new Map<string, string>();
  const staging = dir === undefined ? undefined : resolve(dir);
  const nextAction = "Pass existing regular files inside " + base + ".";
  function inputInfo(path: string) {
    const info = inputStat(path);
    if (!info)
      refuse("EVIDENCE_INVALID_INPUT", "Missing input " + relative(real, path) + ".", nextAction);
    return info;
  }
  async function visit(path: string, key: string, chain: readonly Dir[]) {
    await hooks.checkpoint?.("import");
    checkChain(chain);
    const info = inputInfo(path);
    if (info.isDirectory()) {
      if (staging !== undefined && inside(staging, path)) unsafe(path);
      const next = [...chain, { path, dev: info.dev, ino: info.ino }];
      for (const name of readInput(path, () => readdirSync(path)).sort())
        await visit(join(path, name), key ? key + "/" + name : name, next);
      return;
    }
    if (!key || !info.isFile()) unsafe(path);
    if (sources.has(key))
      refuse(
        "EVIDENCE_INVALID_INPUT",
        "Duplicate input " + key + ".",
        "Pass disjoint paths relative to the base.",
      );
    if (dir === undefined) {
      const check = screen?.(key, path);
      remaining -= read(path, info, remaining, (chunk) => check?.update(chunk), chain).bytes;
      check?.finish();
    } else {
      const target = join(dir, key);
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      const fd = openSync(target, "wx", 0o600);
      try {
        remaining -= read(path, info, remaining, (chunk) => writeFileSync(fd, chunk), chain).bytes;
      } finally {
        closeSync(fd);
      }
    }
    sources.set(key, path);
  }
  const top = directory(real);
  if (links !== undefined) {
    const root = realBase(links.root);
    const rootDir = directory(root);
    const action = "Point the link at an existing regular file inside " + links.root + ".";
    for (const { path: key, target } of links.links) {
      if (!safe(key) || typeof target !== "string" || !target || target.includes("\0"))
        refuse("EVIDENCE_INVALID_INPUT", "Invalid link " + JSON.stringify(key) + ".", action);
      // A relative target resolves from the link's directory, as a symlink's does.
      const resolved = resolve(base, dirname(key), target);
      let source: string;
      try {
        source = realpathSync(resolved);
      } catch (error) {
        checkUnreadableInput(resolved, (error as NodeJS.ErrnoException).code);
        return refuse("EVIDENCE_INVALID_INPUT", "Missing link target " + target + ".", action);
      }
      const rel = relative(root, source);
      if (rel === ".." || rel.startsWith("../") || isAbsolute(rel))
        refuse("EVIDENCE_INVALID_INPUT", "Link target " + target + " is outside the root.", action);
      const chain = parents(rootDir, rel, inputInfo);
      if (!rel || !inputInfo(source).isFile())
        refuse(
          "EVIDENCE_INVALID_INPUT",
          "Link target " + target + " is not a regular file.",
          action,
        );
      await visit(source, key, chain);
    }
  }
  for (const path of paths) {
    const full = resolve(base, path);
    // Accept paths spelled through the requested base or its real path.
    const key = [relative(base, full), relative(real, full)].find(
      (candidate) => candidate !== ".." && !candidate.startsWith("../") && !isAbsolute(candidate),
    );
    if (key === undefined)
      refuse(
        "EVIDENCE_INVALID_INPUT",
        "Input outside base: " + path + ".",
        "Pass existing regular files inside " +
          base +
          ", or set --base to a directory that contains them.",
      );
    await visit(key === "" ? real : join(real, key), key, parents(top, key, inputInfo));
  }
  return sources;
}

/** The real path of a put base, refused as input when it is missing or not a directory. */
export function realBase(base: string): string {
  let real: string;
  try {
    real = realpathSync(base);
  } catch (error) {
    checkUnreadableInput(base, (error as NodeJS.ErrnoException).code);
    return refuse(
      "EVIDENCE_INVALID_INPUT",
      "Missing put base " + base + ".",
      "Set --base (API: base) to an existing directory that contains the inputs.",
    );
  }
  directory(real);
  return real;
}

export interface Ingest {
  config: StoreConfig;
  hooks: Hooks;
  base: string;
  stage: Dir;
  /** Unpredictable name the producer's files directory was renamed to. */
  walk: string;
  limit: number;
  approved: boolean;
  sources: Map<string, string>;
  signal: AbortSignal | undefined;
  /** Counter increments for this operation, persisted as one fragment each. */
  counters: Map<string, number>;
}

function bump(ctx: Ingest, name: string) {
  ctx.counters.set(name, (ctx.counters.get(name) ?? 0) + 1);
}

/**
 * The guard for one stored key: path and source-path checks now, then the
 * streamed content. Each refusal throws RestrictedEvidenceError.
 */
export function guard(
  policy: SensitivityPolicy | undefined,
  key: string,
  source: string | undefined,
): { update(chunk: Uint8Array): void; finish(): void } {
  function inspect(decision: Inspection) {
    if (decision === undefined || decision.ok !== false) return;
    const error = new ToolError(
      "EVIDENCE_RESTRICTED",
      "Sensitive evidence refused: " + key + " (" + decision.ruleId + ").",
      decision.alternative || SANITIZE_OR_OMIT,
    );
    error.name = "RestrictedEvidenceError";
    throw Object.assign(error, { file: key, ruleId: decision.ruleId, sourcePath: source ?? null });
  }
  inspect(policy?.inspectPath(key));
  if (source !== undefined) inspect(policy?.inspectSourcePath?.(source));
  const inspector = policy?.inspector(key);
  return {
    update: (chunk) => inspect(inspector?.update(chunk)),
    finish: () => inspect(inspector?.finish()),
  };
}

async function install(
  ctx: Ingest,
  path: string,
  target: string,
  bytes: number,
  digest: string,
  stamp: BigIntStats,
  chain: readonly Dir[],
) {
  const shard = join(ctx.base, "blobs", "sha256", digest.slice(0, 2));
  const blob = join(shard, digest);
  const link = ctx.hooks.link ?? linkSync;
  const valid = () => validBlob(blob, bytes, digest, ctx.config.verifyOnReuse === true);
  function checkStaged() {
    checkChain(chain);
    const current = lstatSync(path, { bigint: true });
    // Links by other writers change a shared inode's ctime, so compare
    // identity, size, mtime and mode only.
    checkIdentity(stamp, current, path);
    if ((current.mode & 0o7777n) !== 0o400n) unsafe(path);
    return current;
  }
  if (checkStaged().ctimeNs !== stamp.ctimeNs) unsafe(path);
  if (bytes === 0) {
    renameSync(path, target);
    return false;
  }
  for (let retries = 0; ; retries++) {
    try {
      try {
        checkStaged();
        link(path, blob);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (!valid())
          await locked(ctx.base, async () => {
            if (valid()) return;
            await ctx.hooks.checkpoint?.("repair");
            const tmp = join(shard, "." + randomUUID());
            checkStaged();
            link(path, tmp);
            try {
              renameSync(tmp, blob);
            } catch (err) {
              unlinkSync(tmp);
              throw err;
            }
            flush(shard);
            bump(ctx, "agent_evidence_invalid_blob_repairs_total");
          });
      }
      flush(shard);
      await ctx.hooks.checkpoint?.("blob");
      try {
        link(blob, target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          checkStaged();
          if (!present(dirname(target))) unsafe(target);
          if (retries >= 3)
            refuse(
              "EVIDENCE_IO",
              "Blob repeatedly moved during installation.",
              "Retry the write after maintenance finishes.",
            );
          continue;
        }
        throw error;
      }
      await ctx.hooks.checkpoint?.("linked");
      checkStaged();
      unlinkSync(path);
      return false;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EMLINK") {
        checkStaged();
        renameSync(path, target);
        bump(ctx, "agent_evidence_emlink_fallback_total");
        return false;
      }
      if (code !== "EPERM" && code !== "ENOTSUP") throw error;
      checkStaged();
      copy(path, target);
      checkStaged();
      unlinkSync(path);
      return true;
    }
  }
}

export async function ingest(
  ctx: Ingest,
): Promise<Pick<EvidenceManifestV2, "files" | "dedupMode" | "summary">> {
  const files: EvidenceManifestV2["files"] = [];
  let logicalBytes = 0;
  const mode: { dedup: EvidenceManifestV2["dedupMode"] } = { dedup: "hardlink" };
  const output = join(ctx.stage.path, "committed", "files");
  const shards = new Set<string>();
  const policy = ctx.approved ? undefined : ctx.config.policy;
  async function walk(rel: string, parent: readonly Dir[]) {
    const dir = rel ? join(ctx.walk, rel) : ctx.walk;
    const chain = enter(dir, parent);
    mkdirSync(join(output, rel), { mode: 0o700 });
    for (const name of readdirSync(dir).sort()) {
      cancelled(ctx.signal);
      const path = join(dir, name);
      const key = rel ? rel + "/" + name : name;
      await ctx.hooks.checkpoint?.("inspect");
      checkChain(chain);
      const info = lstatSync(path, { bigint: true });
      if (info.isDirectory()) {
        await walk(key, chain);
        continue;
      }
      if (!info.isFile() || info.nlink !== 1n) unsafe(key);
      const source = ctx.sources.get(key);
      const check = guard(policy, key, source);
      const hash = createHash("sha256");
      const { bytes, stamp } = read(
        path,
        info,
        ctx.limit - logicalBytes,
        (chunk) => {
          hash.update(chunk);
          check.update(chunk);
        },
        chain,
        true,
      );
      check.finish();
      const sha256 = hash.digest("hex");
      logicalBytes += bytes;
      const prefix = sha256.slice(0, 2);
      if (bytes && !shards.has(prefix)) {
        subdir(ctx.base, "blobs", "sha256", prefix);
        shards.add(prefix);
      }
      if (await install(ctx, path, join(output, key), bytes, sha256, stamp, chain))
        mode.dedup = "copy-fallback";
      files.push({ path: key, bytes, sha256, sourcePath: source ?? null, kind: "file" });
    }
    flush(join(output, rel));
  }
  await walk("", [ctx.stage]);
  const dedupMode = mode.dedup;
  return { files, dedupMode, summary: { logicalBytes, fileCount: files.length } };
}
