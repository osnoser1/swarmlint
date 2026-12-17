import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";

import type { RepoEvidenceStore } from "../evidence/types.ts";
import { isTimestamp } from "../shared/files.ts";
import { outside } from "./git.ts";

export type EvidenceAdapter = Pick<RepoEvidenceStore, "findRefs" | "verifyRef">;

export const missingStore: EvidenceAdapter = {
  findRefs: () => Promise.resolve([]),
  verifyRef: (ref) => Promise.resolve({ ok: false, ref, reason: "run-not-found" }),
};

export interface ProofPolicy {
  store: EvidenceAdapter;
  repo: string;
  root: string;
  neededUntil: number;
  now: () => number;
}

function digest(file: string, size: number, expired: () => boolean) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size !== size) return undefined;
    const hash = createHash("sha256");
    const buffer = Buffer.alloc(65536);
    let total = 0;
    while (total <= size) {
      if (expired()) return undefined;
      const count = readSync(fd, buffer, 0, buffer.length, null);
      if (!count) return total === size ? hash.digest("hex") : undefined;
      hash.update(buffer.subarray(0, count));
      total += count;
    }
    return undefined;
  } finally {
    closeSync(fd);
  }
}

function relativeObject(path: string) {
  return path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

export async function exported(
  proof: ProofPolicy | undefined,
  worktree: string,
  path: string,
  size: number,
  admin: string | undefined,
  expired: () => boolean = () => false,
): Promise<boolean> {
  try {
    if (!proof || admin === undefined || proof.store === missingStore || expired()) return false;
    const { store } = proof;
    const sha256 = digest(join(worktree, path), size, expired);
    if (sha256 === undefined || expired()) return false;
    // Passing headSha would switch to the commit index shared by other checkouts.
    const refs = await store.findRefs({ worktree, path, sha256 });
    if (!refs.length || expired()) return false;
    const root = await outside("real", proof.root);
    if (root === worktree || root.startsWith(worktree + "/")) return false;
    if (root === admin || root.startsWith(admin + "/")) return false;
    for (const ref of refs) {
      if (expired()) return false;
      if (
        !Object.is(ref.version, 1) ||
        !proof.repo ||
        ref.repo !== proof.repo ||
        ref.sha256 !== sha256 ||
        !relativeObject(ref.path) ||
        !relativeObject(ref.runId) ||
        ref.runId.includes("/")
      )
        continue;
      const { repo, runId, path: storedPath, headSha: storedHead } = ref;
      const result = await store.verifyRef(ref);
      if (!result.ok || result.bytes !== size) continue;
      const actual = result.ref;
      if (
        !Object.is(actual.version, 1) ||
        actual.repo !== repo ||
        actual.runId !== runId ||
        actual.path !== storedPath ||
        actual.sha256 !== sha256 ||
        actual.headSha !== storedHead
      )
        continue;
      // Scheduled pruning is advisory. Only a live pin prevents early eviction.
      const now = proof.now();
      if (!Number.isFinite(now) || !Number.isFinite(proof.neededUntil) || proof.neededUntil < now)
        return false;
      if (
        result.retention.pins.some(
          ({ pinId, expiresAt }) =>
            pinId.trim() !== "" &&
            (expiresAt === null ||
              (isTimestamp(expiresAt) && Date.parse(expiresAt) > proof.neededUntil)),
        )
      )
        return true;
    }
  } catch {
    // A store failure must not leak an error payload or grant clearance.
  }
  return false;
}
