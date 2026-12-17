import { resolve } from "node:path";

import { shellQuote } from "../shared/output.ts";
import { usage } from "./cli-args.ts";
import type { MetricsReport } from "./index.ts";
import { pruneEntry } from "./prune-entry.ts";

export const snippet =
  "Use the agent-evidence skill to store, cite or recover durable test results and logs. Read `node_modules/@swarm-ax/swarmready-tools/skills/agent-evidence/SKILL.md` in this repository. Add `@swarm-ax/swarmready-tools` as a dependency if the skill is missing. Run `swarmready help evidence --json` for commands and flags.";

function cronQuote(value: string): string {
  if (value.includes("\n") || value.includes("\r"))
    return usage("Use executable and store paths without line breaks for a cron schedule.");
  // Cron treats percent signs as line breaks even inside shell quotes.
  return value.split("%").map(shellQuote).join("$(printf '\\045')");
}

function systemdQuote(value: string): string {
  return JSON.stringify(value.replaceAll("%", "%%"));
}

function xmlString(value: string): string {
  return (
    "<string>" +
    value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;") +
    "</string>"
  );
}

export function schedule(kind: string): string {
  const argv = [...pruneEntry(), "evidence", "prune", "--all", "--apply"];
  const configuredRoot = process.env.AGENT_EVIDENCE_ROOT;
  const root = configuredRoot === undefined ? undefined : resolve(configuredRoot);
  if (kind === "cron") {
    const environment = root === undefined ? "" : "AGENT_EVIDENCE_ROOT=" + cronQuote(root) + " ";
    return "17 * * * * " + environment + argv.map(cronQuote).join(" ");
  }
  if (kind === "systemd")
    return `# swarmready-prune.service
[Unit]
Description=Prune local evidence
[Service]
Type=oneshot
${root === undefined ? "" : "Environment=" + systemdQuote("AGENT_EVIDENCE_ROOT=" + root) + "\n"}ExecStart=:${argv.map(systemdQuote).join(" ")}

# swarmready-prune.timer
[Unit]
Description=Prune local evidence hourly
[Timer]
OnCalendar=hourly
Persistent=true
[Install]
WantedBy=timers.target`;
  if (kind === "launchd")
    return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>org.swarmready.prune</string>
<key>ProgramArguments</key><array>
${argv.map(xmlString).join("\n")}
</array>
${
  root === undefined
    ? ""
    : "<key>EnvironmentVariables</key><dict><key>AGENT_EVIDENCE_ROOT</key>" +
      xmlString(root) +
      "</dict>\n"
}<key>StartInterval</key><integer>3600</integer>
</dict></plist>`;
  return usage("Choose systemd, launchd or cron for --print-schedule.");
}

export function openMetrics({ samples }: MetricsReport): string {
  const lines: string[] = [];
  const families = new Map<string, string[]>();
  for (const { name, type, labels, value } of samples) {
    const family = type === "counter" ? name.replace(/_total$/u, "") : name;
    const rows = families.get(family) ?? ["# TYPE " + family + " " + type];
    const tags = Object.entries(labels)
      .map(([key, label]) => key + "=" + JSON.stringify(label))
      .join(",");
    rows.push(name + "{" + tags + "} " + value);
    families.set(family, rows);
  }
  for (const rows of families.values()) lines.push(...rows);
  return [...lines, "# EOF"].join("\n");
}
