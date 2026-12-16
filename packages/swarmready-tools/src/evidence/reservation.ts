import { readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";

import {
  atomicWrite,
  fingerprint,
  macProcessStart,
  readOptional,
  readReceipt,
  ToolError,
  withMaintenanceLock,
} from "../shared/index.ts";
import type { EvidenceManifestV2 } from "./types.ts";

export function locked<T>(root: string, base: string, work: () => T): Promise<T> {
  return withMaintenanceLock(
    join(root, "host-eviction.lock.sqlite"),
    () => withMaintenanceLock(join(base, "store.lock.sqlite"), work, { backend: "sqlite" }),
    { backend: "sqlite" },
  );
}

export function processToken(pid: number): string | null {
  try {
    if (process.platform === "darwin") return macProcessStart(pid);
    const stat = readFileSync("/proc/" + pid + "/stat", "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? null;
  } catch {
    return null;
  }
}

interface Owner {
  version: number;
  producer: string;
  agentRunId: string | undefined;
  pid: number;
  processToken: string | null;
  startedAt: string;
}
interface Data {
  owner?: Owner;
  runId?: string | undefined;
  result?: unknown;
}

function live(owner: Owner) {
  try {
    process.kill(owner.pid, 0);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
  const token = processToken(owner.pid);
  return token === null || owner.processToken === null || token === owner.processToken;
}

interface Reservation {
  replay?: { directory: string; runId: string; manifest: EvidenceManifestV2; result: unknown };
  prepare(data: Data): void;
  finish(): void;
  abandon(): void;
}

// Keep the scaffold receipt format behind this adapter until it supports reservations.
export async function reserve(
  root: string,
  base: string,
  dir: string,
  key: string,
  request: string,
  owner: Owner,
): Promise<Reservation> {
  const path = join(dir, fingerprint(key) + ".json");
  const record = (data: Data) => JSON.stringify({ version: 1, fingerprint: request, data });
  let prepared: Data | undefined;
  const reservation: Reservation = {
    prepare(data) {
      atomicWrite(path, record({ owner, runId: data.runId, result: data.result }));
      prepared = data;
    },
    finish() {
      if (prepared) atomicWrite(path, record(prepared));
    },
    abandon() {
      unlinkSync(path);
    },
  };
  function inspect() {
    const receipt = readReceipt(dir, key, request);
    if (!receipt) return undefined;
    const data = receipt.data as Data;
    if (data.owner && live(data.owner))
      throw new ToolError(
        "EVIDENCE_IN_PROGRESS",
        "Key already reserved.",
        "Retry after the active writer exits.",
      );
    if (data.runId !== undefined && /^[\da-fTZ-]+$/u.test(data.runId)) {
      const directory = join(base, "runs", data.runId);
      const json = readOptional(join(directory, "manifest.json"));
      if (json !== undefined)
        return {
          directory,
          runId: data.runId,
          manifest: JSON.parse(json) as EvidenceManifestV2,
          result: data.result,
        };
    }
    return null;
  }
  while (!atomicWrite(path, record({ owner }), "create")) {
    const replay = inspect();
    if (replay) {
      reservation.replay = replay;
      return reservation;
    }
    if (replay === null) {
      // Recheck a dead reservation under the maintenance locks before removing it.
      await locked(root, base, () => {
        if (inspect() === null) unlinkSync(path);
      });
    }
  }
  return reservation;
}
