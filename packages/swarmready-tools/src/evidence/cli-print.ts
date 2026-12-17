import { usage } from "./cli-args.ts";
import type { MetricsReport } from "./index.ts";

export const snippet =
  "Use the agent-evidence skill to store, cite or recover durable test results and logs. Run swarmready help evidence --json for commands and flags.";

export function schedule(kind: string): string {
  const command = "swarmready evidence prune --all --apply";
  if (kind === "cron") return "17 * * * * " + command;
  if (kind === "systemd")
    return `# swarmready-prune.service
[Unit]
Description=Prune local evidence
[Service]
Type=oneshot
ExecStart=${command}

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
${command
  .split(" ")
  .map((arg) => "<string>" + arg + "</string>")
  .join("\n")}
</array>
<key>StartInterval</key><integer>3600</integer>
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
