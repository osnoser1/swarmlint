#!/usr/bin/env node

import { readFileSync } from "node:fs";

import { guardDetail } from "./command.ts";

const messages = {
  process:
    "Shared host: stop only a process you started with kill <recorded-pid> or kill -- -<owned-pgid>.",
  poll: "Shared GitHub quota: run gh pr checks <pr> once, use your harness's PR status notifications, or run timeout <seconds> gh run watch <id> --exit-status.",
};

function field(record: unknown, key: string): unknown {
  if (record === null || typeof record !== "object") return undefined;
  return (record as Record<string, unknown>)[key];
}

function main(): void {
  let payload: unknown;
  try {
    payload = JSON.parse(readFileSync(0, "utf8"));
  } catch {
    console.error("Agent command guard: pass the PreToolUse JSON payload on stdin.");
    process.exitCode = 2;
    return;
  }

  if (field(payload, "hook_event_name") !== "PreToolUse") return;
  if (field(payload, "tool_name") !== "Bash") return;
  const command = field(field(payload, "tool_input"), "command");
  if (typeof command !== "string") {
    console.error("Agent command guard: configure Bash PreToolUse to pass tool_input.command.");
    process.exitCode = 2;
    return;
  }

  const { verdict, segment } = guardDetail(
    command,
    process.env.SWARMREADY_GITHUB_POLL === "user-requested",
  );
  if (verdict !== "allow") {
    const clean = segment.replaceAll(/[\p{C}\s]+/gu, " ").trim();
    const chars = Array.from(clean);
    const short = chars.length > 80 ? chars.slice(0, 79).join("") + "…" : clean;
    console.error(`Blocked ${JSON.stringify(short)}. ${messages[verdict]}`);
    process.exitCode = 2;
  }
}

main();
