import { stripVTControlCharacters } from "node:util";

export class ToolError extends Error {
  readonly code: string;
  readonly nextAction: string;
  constructor(code: string, message: string, nextAction: string) {
    super(message);
    this.code = code;
    this.nextAction = nextAction;
  }
}

// Quote a value for a POSIX shell command in a nextAction.
export function shellQuote(value: string): string {
  return /^[\w./@%+=:,-]+$/u.test(value) ? value : "'" + value.replaceAll("'", "'\\''") + "'";
}

export function requirePlatform(platform: NodeJS.Platform = process.platform): void {
  if (platform !== "linux" && platform !== "darwin")
    throw new ToolError(
      "UNSUPPORTED_PLATFORM",
      "swarmready requires Linux or macOS.",
      "Run swarmready on Linux or macOS.",
    );
}

export interface Warning {
  code: string;
  message: string;
}
export class ToolResult {
  data: unknown;
  human: string;
  error: ToolError | null;
  warnings: Warning[];
  constructor(
    data: unknown,
    human: string,
    error: ToolError | null = null,
    warnings: Warning[] = [],
  ) {
    this.data = data;
    this.human = human;
    this.error = error;
    this.warnings = warnings;
  }
}

interface Envelope {
  schema: 1;
  ok: boolean;
  command: string;
  data: unknown;
  warnings: Warning[];
  error: { code: string; message: string; nextAction: string } | null;
}
export function envelope(
  command: string,
  data: unknown,
  error: ToolError | null = null,
  warnings: Warning[] = [],
): Envelope {
  return {
    schema: 1 as const,
    ok: error === null,
    command,
    data,
    warnings: warnings.map(({ code, message }) => ({ code, message })),
    error:
      error === null
        ? null
        : { code: error.code, message: error.message, nextAction: error.nextAction },
  };
}

export function resultEnvelope(command: string, data: unknown): Envelope {
  return data instanceof ToolResult
    ? envelope(command, data.data, data.error, data.warnings)
    : envelope(command, data);
}

// Report any failure as an actionable error in the tool's own code set.
export function toolError(error: unknown, codes: ReadonlyMap<string, string>): ToolError {
  const failure =
    error instanceof ToolError
      ? error
      : new ToolError(
          "COMMAND_FAILED",
          error instanceof Error ? error.message : String(error),
          "Report this message at https://github.com/swarm-ax/swarmready/issues/new",
        );
  const code = codes.get(failure.code);
  return code === undefined ? failure : new ToolError(code, failure.message, failure.nextAction);
}

// Usage and configuration errors exit 2, so a caller can tell a wrong
// invocation from a failed operation. Every other failure exits 1.
export function exitStatus(code: string): 1 | 2 {
  return /(?:^|_)(?:USAGE|CONFIG)$/u.test(code) ? 2 : 1;
}

function line(text: string): string {
  return stripVTControlCharacters(text).replace(/[\r\n]+/gu, " ");
}

export function emit(result: Envelope, json: boolean): void {
  const { error, data } = result;
  if (json) console.log(JSON.stringify(result));
  else {
    for (const warning of result.warnings)
      console.error(line(warning.code + " " + warning.message));
    if (error !== null)
      console.error(line([error.code, error.message, error.nextAction].join(" ")));
    else console.log(line(typeof data === "string" ? data : JSON.stringify(data)));
  }
  if (error !== null) process.exitCode = exitStatus(error.code);
}
