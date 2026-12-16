#!/usr/bin/env node
import { readdirSync } from "node:fs";
import { basename, extname } from "node:path";

import { emit, envelope, requirePlatform, ToolError } from "./shared/output.ts";

interface Tool {
  schema: {
    name: string;
    description: string;
    commands: readonly unknown[];
    flags: readonly string[];
  };
  run(args: string[]): unknown;
}

async function registry() {
  const dir = new URL("./tools/", import.meta.url);
  const tools = new Map<string, Tool>();
  for (const file of readdirSync(dir).sort()) {
    const extension = extname(import.meta.filename);
    if (!file.endsWith(extension) || file.split(".").length !== 2) continue;
    const tool = (await import(new URL(file, dir).href)) as Tool;
    tools.set(tool.schema.name, tool);
  }
  return tools;
}

const [, bin = "", ...args] = process.argv;
const alias = basename(bin);
if (alias.startsWith("swarmready-")) args.unshift(alias.slice("swarmready-".length));
const json = args.includes("--json");
const [command = "help", ...rest] = args.filter((arg) => arg !== "--json");
try {
  requirePlatform();
  const tools = await registry();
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
