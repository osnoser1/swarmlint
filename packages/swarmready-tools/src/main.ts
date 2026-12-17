import { registry } from "./registry.generated.ts";
import { emit, envelope, requirePlatform, ToolError, ToolResult } from "./shared/output.ts";

interface Tool {
  schema: {
    name: string;
    description: string;
    commands: string[];
    flags: string[];
  };
  run(args: string[], json: boolean): unknown;
  // Maps shared runtime codes to the codes this tool promises its callers.
  codes: ReadonlyMap<string, string>;
}

const prefix = "swarmready-";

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

// The command field names the canonical invocation, never an alias.
function canonical(name: string, rest: string[], listing: boolean, tool?: Tool): string[] {
  if (listing) return [name === "schema" ? "schema" : "help"];
  if (tool === undefined) return [];
  const { name: toolName, commands } = tool.schema;
  if (name === "help" || rest.includes("--help")) return ["help", toolName];
  return [toolName, ...rest.slice(0, 1).filter((arg) => commands.includes(arg))];
}

// argv holds the user arguments. A native binary reached through a
// swarmready-<tool> link passes that basename as invokedAs.
export async function main(argv: string[], invokedAs = ""): Promise<void> {
  const json = argv.includes("--json");
  const args = argv.filter((arg) => arg !== "--json");
  const tools = new Map<string, Tool>();
  for (const tool of registry) tools.set(tool.schema.name, tool);
  const alias = invokedAs.startsWith(prefix) ? invokedAs.slice(prefix.length) : "";
  if (tools.has(alias)) args.unshift(alias);
  const [name = "help", ...rest] = args;
  const listing = name === "schema" || name === "--help" || (name === "help" && rest.length === 0);
  const target = name === "help" ? rest[0] : name;
  const tool = listing ? undefined : tools.get(target ?? "");
  const help = name === "help" || rest.includes("--help");
  const command = ["swarmready", ...canonical(name, rest, listing, tool)].join(" ");
  try {
    requirePlatform();
    if (listing) {
      const schema = {
        commands: ["schema", "help <tool>"],
        flags: ["--json", "--help"],
        tools: Array.from(tools.values(), (entry) => entry.schema),
      };
      emit(envelope(command, schema), json);
    } else if (tool === undefined) {
      throw new ToolError(
        "USAGE",
        "Unknown tool " + target + ".",
        "List the tools with swarmready schema.",
      );
    } else {
      const data = help ? tool.schema : await tool.run(rest, json);
      if (data instanceof ToolResult) {
        const output = json || data.error !== null ? data.data : data.human.split("\n");
        if (Array.isArray(output) && !json) {
          for (const [i, line] of output.entries())
            emit(envelope(command, line, null, i === 0 ? data.warnings : []), false);
        } else emit(envelope(command, output, data.error, data.warnings), json);
      } else if (!json && Array.isArray(data)) {
        for (const line of data as unknown[]) emit(envelope(command, line), false);
      } else emit(envelope(command, data), json);
    }
  } catch (error) {
    emit(envelope(command, null, toolError(error, tool?.codes ?? new Map())), json);
  }
}
