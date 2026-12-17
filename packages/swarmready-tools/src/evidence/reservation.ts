import { join } from "node:path";

import { reserveReceipt, ToolError, withMaintenanceLock } from "../shared/index.ts";
import { subdir } from "./layout.ts";
import { manifestFor } from "./records.ts";
import type { EvidenceManifestV2, PinRecord } from "./types.ts";

export const RUN_ID =
  /^\d{8}T\d{6}Z-[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}-[0-9a-f]{8}$/u;
export const STAGE = /^stage-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** Run repo-local maintenance under the repo lock only; the host lock is for eviction. */
export async function locked<T>(
  base: string,
  work: () => T | Promise<T>,
  waitMs?: number,
): Promise<T> {
  try {
    return await withMaintenanceLock(
      join(base, "store.lock.sqlite"),
      work,
      waitMs === undefined ? {} : { waitMs },
    );
  } catch (error) {
    if (error instanceof ToolError && error.code === "LOCK_BUSY")
      throw new ToolError("EVIDENCE_LOCK_TIMEOUT", error.message, error.nextAction);
    throw error;
  }
}

/** Planned effects of a keyed attempt, persisted in its pending receipt. */
export interface Effects {
  stage?: string;
  runId?: string;
  pin?: PinRecord | null;
  resultJson?: string | undefined;
  result?: unknown;
  /** A commitOnError producer failure; the retry replays it. */
  failure?: { message: string };
}
/** Completed receipt data. A replay finishes `unfinished` indexing first. */
export interface Outcome {
  runId: string;
  resultJson?: string | undefined;
  result?: unknown;
  failure?: { message: string };
  unfinished?: { stage: string; pin: PinRecord | null };
}
export interface Replay extends Outcome {
  directory: string;
  manifest: EvidenceManifestV2;
}

function unreadable(): never {
  throw new ToolError(
    "EVIDENCE_IO",
    "Unreadable idempotency receipt data.",
    "Rerun with a new idempotency key and keep the receipt for inspection.",
  );
}

function parseResult(json: string): unknown {
  if (typeof json !== "string") unreadable();
  try {
    return JSON.parse(json) as unknown;
  } catch {
    unreadable();
  }
}

function replay(base: string, data: unknown): Replay {
  const outcome = data as Partial<Outcome> | null;
  const runId = outcome?.runId;
  if (typeof runId !== "string" || !RUN_ID.test(runId)) unreadable();
  const directory = join(base, "runs", runId);
  const manifest = manifestFor(base, runId);
  if (manifest === undefined)
    throw new ToolError(
      "EVIDENCE_RUN_NOT_FOUND",
      "Run " + runId + " for this idempotency key was pruned.",
      "Rerun with a new idempotency key.",
    );
  return {
    runId,
    result: outcome?.resultJson === undefined ? outcome?.result : parseResult(outcome.resultJson),
    ...(typeof outcome?.failure?.message === "string"
      ? { failure: { message: outcome.failure.message } }
      : {}),
    ...(outcome?.unfinished === undefined ? {} : { unfinished: outcome.unfinished }),
    directory,
    manifest,
  };
}

export interface Keyed {
  replay?: Replay;
  /** True once another process recovered the key; the handle then refuses plan and complete. */
  lost(): boolean;
  plan(effects: Effects): void;
  complete(outcome: Outcome): void;
  abandon(): void;
}

// Adapt the shared receipt to evidence effects. `recover` runs under the repo
// lock for a dead owner: it completes a published attempt and returns its
// outcome, or rolls the attempt back and returns undefined.
export async function reserve(
  base: string,
  key: string,
  command: string,
  fingerprint: string,
  recover: (effects: Effects) => Outcome | undefined,
): Promise<Keyed> {
  const reserved = await reserveReceipt(
    subdir(base, "idempotency"),
    key,
    { command, fingerprint },
    {
      lock: (work) => locked(base, work),
      recover(effects) {
        let outcome: Outcome | undefined;
        try {
          outcome = recover(
            typeof effects === "object" && effects !== null ? (effects as Effects) : {},
          );
        } catch (error) {
          if (error instanceof ToolError && error.code === "EVIDENCE_IN_PROGRESS") throw error;
          // The receipt stays pending, so reconcile can still finish these effects.
          throw new ToolError(
            "EVIDENCE_RECOVERY_REQUIRED",
            "Key " +
              key +
              " was left by a writer that exited, and finishing its effects failed: " +
              (error instanceof Error ? error.message : String(error)),
            "Run swarmready evidence reconcile --apply, then retry the same command.",
          );
        }
        return outcome === undefined ? undefined : { data: outcome };
      },
    },
  );
  if (reserved.replay)
    return {
      replay: replay(base, reserved.data),
      lost: () => false,
      plan() {},
      complete() {},
      abandon() {},
    };
  let lost = false;
  // A recovered key belongs to another process, which finishes or rolls back
  // these effects. Stop here and let the retry replay its outcome.
  const owned = (work: () => void, published?: string) => {
    try {
      work();
    } catch (error) {
      // A handle reports a takeover as EVIDENCE_IN_PROGRESS; it throws that
      // code for nothing else.
      if (!(error instanceof ToolError) || error.code !== "EVIDENCE_IN_PROGRESS") throw error;
      lost = true;
      throw Object.assign(
        new ToolError(
          "EVIDENCE_IN_PROGRESS",
          "Another process recovered idempotency key " +
            key +
            (published === undefined
              ? " before this attempt published a run."
              : " after this attempt published run " + published + "."),
          "Rerun the same command with the same idempotency key; it replays the recovered outcome instead of repeating these effects.",
        ),
        published === undefined ? {} : { runId: published },
      );
    }
  };
  return {
    lost: () => lost,
    plan: (effects) => {
      owned(() => reserved.plan(effects));
    },
    complete: (outcome) => {
      owned(() => reserved.complete(outcome), outcome.runId);
    },
    abandon: () => {
      reserved.abandon();
    },
  };
}
