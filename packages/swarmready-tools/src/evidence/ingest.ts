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
  renameSync,
  unlinkSync,
  writeFileSync,
  type BigIntStats,
} from "node:fs";
import { basename, join, relative, resolve, dirname } from "node:path";

import { ToolError } from "../shared/index.ts";
import { flush, refuse, subdir } from "./layout.ts";
import { locked } from "./reservation.ts";
import type { Inspection, EvidenceManifestV2, EvidenceStore, StoreConfig } from "./types.ts";

export interface Hooks {
  link?: typeof linkSync;
  device?: (path: string) => number;
  checkpoint?: (step: string) => void;
}

function inspect(path: string, decision: Inspection) {
  if (decision === undefined || decision.ok === true) return;
  const error = new ToolError(
    "EVIDENCE_RESTRICTED",
    "Restricted evidence " + path + " (" + decision.ruleId + ").",
    decision.nextAction,
  );
  error.name = "RestrictedEvidenceError";
  throw Object.assign(error, { file: path, ruleId: decision.ruleId });
}

function unsafe(path: string): never {
  refuse(
    "Unsafe or changing input " + path,
    "Submit stable, regular files without symlinks or shared inodes.",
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

function read(
  path: string,
  info: BigIntStats,
  limit: number,
  consume: (chunk: Buffer) => void,
  seal = false,
) {
  if (!info.isFile()) unsafe(path);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    checkIdentity(info, fstatSync(fd, { bigint: true }), path);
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
          "Run exceeds the byte cap.",
          "Reduce the input or set maxBytes within the configured ceiling.",
        );
      consume(buffer.subarray(0, n));
    }
    checkIdentity(info, fstatSync(fd, { bigint: true }), path);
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

export function importFiles(
  dir: string,
  paths: string[],
  limit: number,
  baseDir?: string,
): Map<string, string> {
  let remaining = limit;
  const sources = new Map<string, string>();
  function visit(path: string, key: string) {
    if (key === ".." || key.startsWith("../"))
      refuse("Input outside base: " + path, "Pass paths inside baseDir.");
    const info = lstatSync(path, { bigint: true });
    if (info.isDirectory()) {
      if (path === "/" || resolve(dir).startsWith(resolve(path) + "/")) unsafe(path);
      for (const name of readdirSync(path).sort()) visit(join(path, name), join(key, name));
      return;
    }
    if (!key || !info.isFile()) unsafe(path);
    if (sources.has(key))
      refuse("Duplicate input " + key, "Pass disjoint paths relative to baseDir.");
    const target = join(dir, key);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    const fd = openSync(target, "wx", 0o600);
    try {
      remaining -= read(path, info, remaining, (chunk) => writeFileSync(fd, chunk)).bytes;
    } finally {
      closeSync(fd);
    }
    sources.set(key, path);
  }
  for (const path of paths) {
    const full = resolve(baseDir ?? process.cwd(), path);
    const key = baseDir === undefined ? basename(full) : relative(baseDir, full);
    if (baseDir !== undefined) {
      let parent = resolve(baseDir);
      for (const segment of key.split("/").slice(0, -1)) {
        parent = join(parent, segment);
        if (!lstatSync(parent).isDirectory()) unsafe(parent);
      }
    }
    visit(full, key);
  }
  return sources;
}

interface Ingest {
  root: string;
  config: StoreConfig;
  hooks: Hooks;
  diagnostics: EvidenceStore["diagnostics"];
  base: string;
  stage: string;
  limit: number;
  approved: boolean;
  sources: Map<string, string>;
  signal: AbortSignal | undefined;
}

async function install(
  ctx: Ingest,
  path: string,
  target: string,
  bytes: number,
  digest: string,
  stamp: BigIntStats,
) {
  const shard = join(ctx.base, "blobs", "sha256", digest.slice(0, 2));
  const blob = join(shard, digest);
  const link = ctx.hooks.link ?? linkSync;
  const valid = () => validBlob(blob, bytes, digest, ctx.config.verifyOnReuse === true);
  function checkStaged() {
    const current = lstatSync(path, { bigint: true });
    checkIdentity(stamp, current, path);
    if ((current.mode & 0o7777n) !== 0o400n) unsafe(path);
    return current;
  }
  if (checkStaged().ctimeNs !== stamp.ctimeNs) unsafe(path);
  if (bytes === 0) {
    renameSync(path, target);
    return false;
  }
  for (;;) {
    try {
      try {
        link(path, blob);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (!valid())
          await locked(ctx.root, ctx.base, () => {
            if (valid()) return;
            ctx.hooks.checkpoint?.("repair");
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
            ctx.diagnostics.invalid_blob_repairs_total++;
          });
      }
      flush(shard);
      ctx.hooks.checkpoint?.("blob");
      try {
        link(blob, target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          checkStaged();
          continue;
        }
        throw error;
      }
      // link and unlink change ctime. Compare it only across stable link counts.
      const linked = checkStaged();
      ctx.hooks.checkpoint?.("linked");
      const after = checkStaged();
      if (linked.nlink === after.nlink && linked.ctimeNs !== after.ctimeNs) unsafe(path);
      unlinkSync(path);
      return false;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EMLINK") {
        checkStaged();
        renameSync(path, target);
        ctx.diagnostics.agent_evidence_emlink_fallback_total++;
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
  const input = join(ctx.stage, "files");
  const output = join(ctx.stage, "committed", "files");
  const shards = new Set<string>();
  async function walk(rel: string) {
    const dir = join(input, rel);
    if (!lstatSync(dir).isDirectory()) unsafe(dir);
    mkdirSync(join(output, rel), { mode: 0o700 });
    for (const name of readdirSync(dir).sort()) {
      ctx.signal?.throwIfAborted();
      const path = join(dir, name);
      const key = join(rel, name);
      const info = lstatSync(path, { bigint: true });
      if (info.isDirectory()) {
        await walk(key);
        continue;
      }
      if (!info.isFile() || info.nlink !== 1n) unsafe(key);
      const policy = ctx.approved ? undefined : ctx.config.policy;
      inspect(key, policy?.inspectPath(key));
      const inspector = policy?.inspector(key);
      const hash = createHash("sha256");
      const { bytes, stamp } = read(
        path,
        info,
        ctx.limit - logicalBytes,
        (chunk) => {
          hash.update(chunk);
          inspect(key, inspector?.update(chunk));
        },
        true,
      );
      inspect(key, inspector?.finish());
      const sha256 = hash.digest("hex");
      logicalBytes += bytes;
      const prefix = sha256.slice(0, 2);
      if (bytes && !shards.has(prefix)) {
        subdir(ctx.base, "blobs", "sha256", prefix);
        shards.add(prefix);
      }
      if (await install(ctx, path, join(output, key), bytes, sha256, stamp))
        mode.dedup = "copy-fallback";
      files.push({
        path: key,
        bytes,
        sha256,
        kind: "file",
        sourcePath: ctx.sources.get(key) ?? null,
      });
    }
    flush(join(output, rel));
  }
  await walk("");
  const dedupMode = mode.dedup;
  return { files, dedupMode, summary: { logicalBytes, fileCount: files.length } };
}
