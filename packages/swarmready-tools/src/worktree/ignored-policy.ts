import { shellQuote } from "../shared/output.ts";

export interface IgnoredPolicy {
  evidence?: string[];
  disposable?: string[];
  copiedConfig?: string[];
  unknownBytes?: number;
  classifyCommand?: string;
  exportCommand?: string;
}

export const ignoredFlags = [
  "--ignored-evidence GLOB",
  "--ignored-disposable GLOB",
  "--ignored-copied-config GLOB",
  "--unknown-ignored-bytes N",
  "--classify-command COMMAND",
  "--export-command COMMAND",
];

export function ignoredOption(policy: IgnoredPolicy, flag: string, value: string): boolean {
  if (!value.trim() || /[\r\n]/u.test(value)) return false;
  if (flag === "--classify-command") policy.classifyCommand = value;
  else if (flag === "--export-command") policy.exportCommand = value;
  else if (flag === "--unknown-ignored-bytes") {
    if (!/^\d+$/u.test(value) || !Number.isSafeInteger(Number(value))) return false;
    policy.unknownBytes = Number(value);
  } else {
    if (value.split("/").some((part) => !part || part === "." || part === "..")) return false;
    if (flag === "--ignored-evidence") (policy.evidence ??= []).push(value);
    else if (flag === "--ignored-disposable") (policy.disposable ??= []).push(value);
    else if (flag === "--ignored-copied-config") (policy.copiedConfig ??= []).push(value);
    else return false;
  }
  return true;
}

export function ignoredRetry(policy: IgnoredPolicy = {}): string[] {
  const args: string[] = [];
  for (const pattern of policy.evidence ?? []) args.push("--ignored-evidence", shellQuote(pattern));
  for (const pattern of policy.disposable ?? [])
    args.push("--ignored-disposable", shellQuote(pattern));
  for (const pattern of policy.copiedConfig ?? [])
    args.push("--ignored-copied-config", shellQuote(pattern));
  if (policy.unknownBytes !== undefined)
    args.push("--unknown-ignored-bytes", String(policy.unknownBytes));
  if (policy.classifyCommand !== undefined)
    args.push("--classify-command", shellQuote(policy.classifyCommand));
  if (policy.exportCommand !== undefined)
    args.push("--export-command", shellQuote(policy.exportCommand));
  return args;
}
