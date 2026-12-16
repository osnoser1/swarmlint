import { Buffer } from "node:buffer";

const BLOCK_BYTES = 16 * 1024;
const DEFAULT_PATTERN_BYTES = 4 * 1024;
const DEFAULT_ALTERNATIVE =
  "Drop the file from the submission or keep it ephemeral in the worktree.";

export const EVIDENCE_SENSITIVE_REFUSED = "EVIDENCE_SENSITIVE_REFUSED";

interface SensitivityRule {
  readonly id: string;
  readonly alternative?: string;
}

export interface PathRule extends SensitivityRule {
  matches(relpath: string): boolean;
}

export interface HeaderRule extends SensitivityRule {
  /** Number of prefix bytes to examine. The prefix can be shorter at EOF. */
  readonly bytes: number;
  matches(prefix: string): boolean;
}

export interface ContentRule extends SensitivityRule {
  /**
   * Match a complete signature in a Latin-1 window (one character per byte).
   * Offset locates the window in the file. A zero offset marks the start of
   * the file. 'final' marks the window that reaches the end of the file.
   */
  matches(window: string, offset: number, final: boolean): boolean;
}

export interface SensitivityRules {
  readonly pathRules: readonly PathRule[];
  readonly headerRules?: readonly HeaderRule[];
  readonly contentRules: readonly ContentRule[];
  /** Text overlap in bytes. Defaults to 4096 and accepts integers from 1 to 16384. */
  readonly maxPatternBytes?: number;
}

export interface RestrictedEvidence {
  readonly ok: false;
  readonly version: 1;
  readonly file: string;
  readonly ruleId: string;
  readonly alternative: string;
}

export type SensitivityResult = { readonly ok: true } | RestrictedEvidence;

export interface SensitivityInspector {
  /** A refusal is terminal. Call finish to inspect the last window and obtain the final decision. */
  update(chunk: Uint8Array): RestrictedEvidence | void;
  finish(): SensitivityResult;
}

/**
 * Match config globs case-insensitively against the whole normalized POSIX
 * path. A whole segment ** spans zero or more segments. Within a segment,
 * * matches zero or more characters (including leading dots) and ? matches
 * one. Other characters are literal.
 *
 * Compile content patterns from ECMAScript RegExp source with i as the only
 * flag. Encode non-ASCII literal text as UTF-8 bytes mapped to Latin-1
 * before matching it in a window. A regex subject is at most 16 KiB plus
 * maxPatternBytes. A pattern's full match and any required context must
 * fit within maxPatternBytes to span every window boundary.
 *
 * A hostname token is a maximal run of ASCII letters, digits, dots,
 * hyphens, or underscores. Compare all valid DNS labels case-insensitively
 * after removing a terminal root dot. Compare database names case-sensitively
 * against complete identifiers, delimited by bytes outside letters, digits,
 * underscores, dollar signs, hyphens, and UTF-8 non-ASCII bytes.
 */
export interface SensitivityPolicy {
  inspectPath(relpath: string): SensitivityResult;
  inspector(relpath: string): SensitivityInspector;
}

const OK = { ok: true } as const;

function restricted(file: string, rule: SensitivityRule): RestrictedEvidence {
  return {
    ok: false,
    version: 1,
    file,
    ruleId: rule.id,
    alternative: rule.alternative ?? DEFAULT_ALTERNATIVE,
  };
}

/**
 * Scan 16 KiB of new text per window with up to maxPatternBytes of overlap.
 * Binary signatures are checked once as their prefix becomes available.
 * Every byte of a file that passes the guard is inspected.
 */
export function createSensitivityPolicy(rules: SensitivityRules): SensitivityPolicy {
  const carryBytes = rules.maxPatternBytes ?? DEFAULT_PATTERN_BYTES;
  if (!Number.isInteger(carryBytes) || carryBytes < 1 || carryBytes > BLOCK_BYTES)
    throw new RangeError("Set maxPatternBytes to an integer from 1 to 16384.");

  const headerRules = [...(rules.headerRules ?? [])].sort(
    (first, second) => first.bytes - second.bytes,
  );
  let maxHeaderBytes = 0;
  for (const rule of headerRules) {
    if (!Number.isInteger(rule.bytes) || rule.bytes < 1 || rule.bytes > BLOCK_BYTES)
      throw new RangeError("Set header rule bytes to an integer from 1 to 16384.");
    maxHeaderBytes = Math.max(maxHeaderBytes, rule.bytes);
  }

  function inspectPath(relpath: string): SensitivityResult {
    for (const rule of rules.pathRules) {
      if (rule.matches(relpath)) return restricted(relpath, rule);
    }
    return OK;
  }

  return {
    inspectPath,
    inspector(relpath) {
      const pathDecision = inspectPath(relpath);
      let refusal = pathDecision.ok ? undefined : pathDecision;
      let buffer: Buffer | undefined;
      let used = 0;
      let overlap = 0;
      let offset = 0;
      let finished = false;

      function scanHeader(previous: number, final: boolean): RestrictedEvidence | undefined {
        if (!buffer || offset !== 0 || previous >= maxHeaderBytes) return undefined;
        const prefix = buffer.toString("latin1", 0, Math.min(used, maxHeaderBytes));
        for (const rule of headerRules) {
          if (
            previous < rule.bytes &&
            (used >= rule.bytes || final) &&
            rule.matches(prefix.slice(0, rule.bytes))
          )
            return restricted(relpath, rule);
        }
        return undefined;
      }

      function scanText(final: boolean): RestrictedEvidence | undefined {
        if (!buffer || rules.contentRules.length === 0) return undefined;
        const window = buffer.toString("latin1", 0, used);
        for (const rule of rules.contentRules) {
          if (rule.matches(window, offset, final)) return restricted(relpath, rule);
        }
        return undefined;
      }

      return {
        update(chunk) {
          if (refusal) return refusal;
          if (finished || chunk.length === 0) return undefined;
          if (rules.contentRules.length === 0 && used >= maxHeaderBytes) return undefined;
          buffer ??= Buffer.alloc(BLOCK_BYTES + carryBytes);
          let cursor = 0;
          while (cursor < chunk.length) {
            const limit = overlap + BLOCK_BYTES;
            if (used === limit) {
              buffer.copy(buffer, 0, used - carryBytes, used);
              offset += used - carryBytes;
              used = carryBytes;
              overlap = carryBytes;
            }

            const previous = used;
            const count = Math.min(overlap + BLOCK_BYTES - used, chunk.length - cursor);
            buffer.set(chunk.subarray(cursor, cursor + count), used);
            cursor += count;
            used += count;
            refusal = scanHeader(previous, false);
            if (refusal) return refusal;
            if (used === overlap + BLOCK_BYTES) {
              refusal = scanText(false);
              if (refusal) return refusal;
            }
            if (rules.contentRules.length === 0 && used >= maxHeaderBytes) return undefined;
          }
          return undefined;
        },
        finish() {
          if (!finished) refusal ??= scanHeader(used, true) ?? scanText(true);
          finished = true;
          buffer = undefined;
          return refusal ?? OK;
        },
      };
    },
  };
}

export function composePolicies(
  core: SensitivityPolicy,
  consumer: SensitivityPolicy,
): SensitivityPolicy {
  function inspectPath(relpath: string): SensitivityResult {
    const result = core.inspectPath(relpath);
    return result.ok ? consumer.inspectPath(relpath) : result;
  }

  return {
    inspectPath,
    inspector(relpath) {
      const pathDecision = inspectPath(relpath);
      if (!pathDecision.ok) return { update: () => pathDecision, finish: () => pathDecision };
      const base = core.inspector(relpath);
      const extra = consumer.inspector(relpath);
      let early: RestrictedEvidence | void;
      return {
        update(chunk) {
          early ??= base.update(chunk) ?? extra.update(chunk);
          return early;
        },
        finish() {
          if (early) return early;
          const result = base.finish();
          return result.ok ? extra.finish() : result;
        },
      };
    },
  };
}
