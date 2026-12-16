import { ToolError } from "../shared/output.ts";

export const schema = {
  name: "evidence",
  description: "Evidence storage is pending #401.",
  commands: [] as string[],
  flags: ["--help", "--json"],
};

export function run(_args: string[]): unknown {
  throw new ToolError(
    "EVIDENCE_NOT_IMPLEMENTED",
    schema.description,
    "Track https://github.com/swarm-ax/swarmready/issues/401",
  );
}
