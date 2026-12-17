import { join } from "node:path";

import { writeRecord, pinId, isTimestamp } from "../shared/index.ts";
import { refuse, subdir } from "./layout.ts";
import { RUN_ID } from "./reservation.ts";
import type { RunSummary, EvidenceManifestV2, PutOptions, PinRecord } from "./types.ts";
export function usage(reason: string, action: string): never {
  refuse("EVIDENCE_USAGE", reason, action);
}

export function day(id: string): string {
  return id.slice(0, 4) + "-" + id.slice(4, 6) + "-" + id.slice(6, 8);
}

export function summary(m: EvidenceManifestV2): RunSummary & { version: number } {
  const { agentRunId } = m.actor;
  return {
    version: 1,
    runId: m.runId,
    producer: m.producer,
    ...(agentRunId === undefined ? {} : { agentRunId }),
    createdAt: m.createdAt,
    logicalBytes: m.summary.logicalBytes,
    fileCount: m.summary.fileCount,
  };
}

export function pointer(base: string, kind: string, key: string, id: string, data: object): void {
  writeRecord(join(subdir(base, "links", kind, key), id + ".json"), JSON.stringify(data), "create");
}

export const PIN_ID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}-[a-f0-9]{8}$/u;

export function changeRequestId(options: Pick<PutOptions, "pr" | "changeRequest">): string | null {
  const { pr, changeRequest } = options;
  if (pr !== undefined && changeRequest !== undefined)
    usage("Both pr and changeRequest supplied.", "Pass only one of pr or changeRequest.");
  if (pr !== undefined) {
    if (!Number.isSafeInteger(pr) || pr <= 0)
      usage("Invalid pr " + pr + ".", "Pass pr as a positive integer.");
    return "pr-" + pr;
  }
  if (changeRequest === undefined) return null;
  const match = /^([a-z][a-z0-9]*)-([a-z0-9][a-z0-9._-]*)$/u.exec(changeRequest.toLowerCase());
  const kind = match?.[1];
  const suffix = match?.[2];
  if (kind === undefined || suffix === undefined || changeRequest.length > 255)
    usage(
      "Invalid change request " + JSON.stringify(changeRequest) + ".",
      "Pass <kind>-<id>, such as pr-12 or mr-7.",
    );
  if (["pr", "mr", "cr"].includes(kind)) {
    if (!/^[0-9]+$/u.test(suffix))
      usage("Change request " + changeRequest + " needs a number.", "Pass " + kind + "-<number>.");
    return kind + "-" + (suffix.replace(/^0+/u, "") || "0");
  }
  return kind + "-" + suffix;
}

export function plan(
  pin: { ref: string; reason: string; days: number | null },
  host: string,
  now: number,
  runIds: string[],
  actor: EvidenceManifestV2["actor"],
): PinRecord {
  const days = pin.days;
  return {
    version: 1,
    pinId: pinId(host, now),
    runIds,
    ref: pin.ref,
    reason: pin.reason,
    createdBy: actor.agentRunId ?? actor.sessionId ?? null,
    createdAt: new Date(now).toISOString(),
    expiresAt: days === null ? null : new Date(now + days * 86400000).toISOString(),
  };
}

export function validPin(value: unknown): value is PinRecord {
  const p = value as Partial<PinRecord> | null;
  return (
    p?.version === 1 &&
    typeof p.pinId === "string" &&
    PIN_ID.test(p.pinId) &&
    Array.isArray(p.runIds) &&
    p.runIds.length > 0 &&
    p.runIds.every((id) => typeof id === "string" && RUN_ID.test(id)) &&
    new Set(p.runIds).size === p.runIds.length &&
    typeof p.ref === "string" &&
    !!p.ref.trim() &&
    typeof p.reason === "string" &&
    !!p.reason.trim() &&
    (p.createdBy === null || (typeof p.createdBy === "string" && !!p.createdBy.trim())) &&
    isTimestamp(p.createdAt) &&
    (p.expiresAt === null || (isTimestamp(p.expiresAt) && p.expiresAt > p.createdAt))
  );
}
