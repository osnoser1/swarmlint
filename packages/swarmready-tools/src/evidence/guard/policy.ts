import { Buffer } from "node:buffer";

import { ToolError } from "../../shared/output.ts";

const BLOCK_BYTES = 16 * 1024;
const CARRY_BYTES = 4 * 1024;

export interface PathRule {
  readonly id: string;
  matches(relpath: string): boolean;
}

export interface ContentRule {
  readonly id: string;
  /**
   * Match a complete signature in a Latin-1 window (one character per byte).
   * Offset locates the window in the file. A zero offset marks the start of
   * the file. 'final' marks the window that reaches the end of the file.
   */
  matches(window: string, offset: number, final: boolean): boolean;
}

export interface SensitivityRules {
  readonly pathRules: readonly PathRule[];
  readonly contentRules: readonly ContentRule[];
}

export interface SensitivityContext {
  readonly repo: string;
  readonly producer: string;
  /** Map the normalized staged path to a source path usable from the caller's working directory. */
  sourcePath?(relpath: string): string;
}

export type SensitivityResult = { readonly ok: true } | RestrictedEvidence;

export interface SensitivityInspector {
  update(chunk: Uint8Array): void;
  finish(): SensitivityResult;
}

/**
 * Consumer config adapters use case-sensitive POSIX path globs. A whole
 * segment ** matches zero or more segments. Within a segment, * matches
 * zero or more characters and ? matches one. Other characters are literal,
 * including dots. Match the entire relative path.
 *
 * Content patterns use JavaScript RegExp source with no flags or with i.
 * Hostnames use case-insensitive exact labels: compare all dot-separated
 * labels after stripping a terminal DNS dot, without substring or suffix
 * matching. Translate config patterns into rules before composing policies.
 */
export interface SensitivityPolicy {
  inspectPath(relpath: string): SensitivityResult;
  inspector(relpath: string): SensitivityInspector;
}

const OK = { ok: true } as const;

function shellQuote(value: string): string {
  return "'" + value.split("'").join("'\\''") + "'";
}

export class RestrictedEvidenceError extends ToolError {
  readonly ok = false as const;
  readonly version = 1 as const;
  readonly file: string;
  readonly ruleId: string;

  constructor(file: string, ruleId: string, context: SensitivityContext) {
    const source = context.sourcePath?.(file) ?? file;
    const operand = source.startsWith("-") ? "./" + source : source;
    const alternative =
      ruleId === "path.opaque" || ruleId.startsWith("content.archive.")
        ? "Unpack the archive and put the files uncompressed."
        : "Drop the file from the submission or keep it ephemeral in the worktree.";
    super(
      "EVIDENCE_SENSITIVE_REFUSED",
      "Restricted evidence in " + JSON.stringify(file) + " (" + ruleId + ").",
      "# " +
        alternative +
        " For a manual single-file put, replace <why> with your reason.\n" +
        "swarmready evidence put " +
        shellQuote(operand) +
        " --repo " +
        shellQuote(context.repo) +
        " --producer " +
        shellQuote(context.producer) +
        ' --allow-sensitive --reason "<why>"',
    );
    this.file = file;
    this.ruleId = ruleId;
  }
}

export type RestrictedEvidence = RestrictedEvidenceError;

/**
 * Inspect each 16 KiB of input with up to 4 KiB of carry from the previous
 * block. Every byte is scanned. Signatures up to 4 KiB can cross any block
 * boundary. Chunk size and file size do not change the memory bound.
 */
export function createSensitivityPolicy(
  rules: SensitivityRules,
  context: SensitivityContext,
): SensitivityPolicy {
  function inspectPath(relpath: string): SensitivityResult {
    for (const rule of rules.pathRules) {
      if (rule.matches(relpath)) return new RestrictedEvidenceError(relpath, rule.id, context);
    }
    return OK;
  }

  return {
    inspectPath,
    inspector(relpath) {
      let result = inspectPath(relpath);
      let buffer: Buffer | undefined;
      let used = 0;
      let overlap = 0;
      let offset = 0;
      let finished = false;

      function scan(final: boolean): SensitivityResult {
        if (!buffer) return OK;
        const window = buffer.toString("latin1", 0, used);
        for (const rule of rules.contentRules) {
          if (rule.matches(window, offset, final)) {
            return new RestrictedEvidenceError(relpath, rule.id, context);
          }
        }
        return OK;
      }

      return {
        update(chunk) {
          if (finished || !result.ok || rules.contentRules.length === 0 || chunk.length === 0)
            return;
          buffer ??= Buffer.alloc(BLOCK_BYTES + CARRY_BYTES);
          let cursor = 0;
          while (cursor < chunk.length) {
            if (used === overlap + BLOCK_BYTES) {
              result = scan(false);
              if (!result.ok) return;
              buffer.copy(buffer, 0, used - CARRY_BYTES, used);
              offset += used - CARRY_BYTES;
              used = CARRY_BYTES;
              overlap = CARRY_BYTES;
            }
            const limit = overlap + BLOCK_BYTES;
            const count = Math.min(limit - used, chunk.length - cursor);
            buffer.set(chunk.subarray(cursor, cursor + count), used);
            cursor += count;
            used += count;
          }
        },
        finish() {
          if (!finished && result.ok) result = scan(true);
          finished = true;
          buffer = undefined;
          return result;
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
      if (!pathDecision.ok) return { update() {}, finish: () => pathDecision };
      const base = core.inspector(relpath);
      const extra = consumer.inspector(relpath);
      return {
        update(chunk) {
          base.update(chunk);
          extra.update(chunk);
        },
        finish() {
          const result = base.finish();
          const extraResult = extra.finish();
          return result.ok ? extraResult : result;
        },
      };
    },
  };
}
