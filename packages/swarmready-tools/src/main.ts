import { registry } from "./registry.generated.ts";
import { emit, envelope, requirePlatform, ToolError } from "./shared/output.ts";

interface Tool {
  schema: {
    name: string;
    description: string;
    commands: string[];
    flags: string[];
  };
  run(args: string[]): unknown;
}

const prefix = "swarmready-";

// argv holds the user arguments. A native binary reached through a
// swarmready-<tool> link passes that basename as invokedAs.
export async function main(argv: string[], invokedAs = ""): Promise<void> {
  const json = argv.includes("--json");
  const args = argv.filter((arg) => arg !== "--json");
  let command = args[0] ?? "help";
  try {
    requirePlatform();
    const tools = new Map<string, Tool>();
    for (const tool of registry) tools.set(tool.schema.name, tool);
    const alias = invokedAs.startsWith(prefix) ? invokedAs.slice(prefix.length) : "";
    if (tools.has(alias)) args.unshift(alias);
    const [name = "help", ...rest] = args;
    command = name;
    const schema = {
      commands: ["schema", "help <tool>"],
      flags: ["--json", "--help"],
      tools: Array.from(tools.values(), (tool) => tool.schema),
    };
    if (name === "schema" || name === "--help" || (name === "help" && rest.length === 0)) {
      emit(envelope(name, schema), json);
    } else {
      const target = name === "help" ? rest[0] : name;
      const tool = tools.get(target ?? "");
      if (tool === undefined)
        throw new ToolError(
          "UNKNOWN_TOOL",
          "Unknown tool " + target + ".",
          "List the tools with swarmready schema.",
        );
      const help = name === "help" || rest.includes("--help");
      emit(envelope(name, help ? tool.schema : await tool.run(rest)), json);
    }
  } catch (error) {
    emit(
      envelope(
        command,
        null,
        error instanceof ToolError
          ? error
          : new ToolError(
              "COMMAND_FAILED",
              error instanceof Error ? error.message : String(error),
              "Report this message at https://github.com/swarm-ax/swarmready/issues/new",
            ),
      ),
      json,
    );
  }
}
