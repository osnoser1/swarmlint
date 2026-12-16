#!/usr/bin/env node
import { basename } from "node:path";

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

const [, bin = "", ...args] = process.argv;
const alias = basename(bin);
if (alias.startsWith("swarmready-")) args.unshift(alias.slice("swarmready-".length));
const json = args.includes("--json");
const [command = "help", ...rest] = args.filter((arg) => arg !== "--json");
try {
  requirePlatform();
  const tools = new Map<string, Tool>();
  for (const tool of registry) tools.set(tool.schema.name, tool);
  const schema = {
    commands: ["schema", "help <tool>"],
    flags: ["--json", "--help"],
    tools: Array.from(tools.values(), (tool) => tool.schema),
  };
  if (command === "schema" || command === "--help" || (command === "help" && rest.length === 0)) {
    emit(envelope(command, schema), json);
  } else {
    const name = command === "help" ? rest[0] : command;
    const tool = tools.get(name ?? "");
    if (tool === undefined)
      throw new ToolError("UNKNOWN_TOOL", "Unknown tool " + name + ".", "Run swarmready schema.");
    const help = command === "help" || rest.includes("--help");
    emit(envelope(command, help ? tool.schema : await tool.run(rest)), json);
  }
} catch (error) {
  emit(
    envelope(
      command,
      null,
      error instanceof ToolError
        ? error
        : new ToolError("COMMAND_FAILED", String(error), "Run swarmready schema."),
    ),
    json,
  );
}
