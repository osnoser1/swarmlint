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

interface Envelope {
  schema: 1;
  ok: boolean;
  command: string;
  data: unknown;
  warnings: string[];
  error: { code: string; message: string; nextAction: string } | null;
}
export function envelope(
  command: string,
  data: unknown,
  error: ToolError | null = null,
  warnings: string[] = [],
): Envelope {
  return {
    schema: 1 as const,
    ok: error === null,
    command,
    data,
    warnings,
    error:
      error === null
        ? null
        : { code: error.code, message: error.message, nextAction: error.nextAction },
  };
}

export function emit(result: Envelope, json: boolean): void {
  const { error, data } = result;
  if (json) console.log(JSON.stringify(result));
  else {
    const text =
      error === null
        ? typeof data === "string"
          ? data
          : JSON.stringify(data)
        : [error.code, error.message, error.nextAction].join(" ");
    const line = stripVTControlCharacters(text).replace(/[\r\n]+/gu, " ");
    if (error === null) console.log(line);
    else console.error(line);
  }
  if (error !== null) process.exitCode = 1;
}
