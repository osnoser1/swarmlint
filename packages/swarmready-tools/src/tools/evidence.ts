import { ToolError } from "../shared/output.ts";

export const schema = {
  name: "evidence",
  description: "Evidence storage is pending #401.",
  commands: [] as string[],
  flags: ["--help", "--json"],
};

// The CLI reports these shared runtime codes as the closed evidence codes of
// docs/evidence-store.md. Evidence codes pass through unchanged.
export const codes: ReadonlyMap<string, string> = new Map([
  ["COMMAND_FAILED", "EVIDENCE_IO"],
  ["INVALID_HOST_ID", "EVIDENCE_IO"],
  ["LOCK_BUSY", "EVIDENCE_LOCK_TIMEOUT"],
  ["SQLITE_UNAVAILABLE", "EVIDENCE_UNSUPPORTED_FILESYSTEM"],
  ["UNREADABLE_RECORD", "EVIDENCE_IO"],
  ["UNSUPPORTED_PLATFORM", "EVIDENCE_UNSUPPORTED_OS"],
  ["UNSUPPORTED_RECORD", "EVIDENCE_IO"],
]);

export function run(_args: string[]): unknown {
  throw new ToolError(
    "EVIDENCE_NOT_IMPLEMENTED",
    schema.description,
    "Track https://github.com/swarm-ax/swarmready/issues/401",
  );
}
