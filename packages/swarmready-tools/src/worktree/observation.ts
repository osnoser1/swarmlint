import { observe } from "./git.ts";
import { linuxPaths } from "./linux-process.ts";
import type { Match } from "./mounts.ts";
export { linuxPaths };
export interface View {
  paths: string[];
  complete: boolean;
  partial?: boolean;
  match?: (target: string, allow?: string[]) => Match;
}
export function macPaths(run: typeof observe = observe): View {
  const ps = run(["/bin/ps", "-A", "-o", "pid="], 5000);
  const { output } = run(["/usr/sbin/lsof", "-nP", "-w", "-F0pn", "-p", "^" + process.pid], 5000);
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const field of output.split(/\0\n?/u)) {
    if (field.startsWith("n/")) paths.push(field.slice(1));
    if (/^p\d+$/u.test(field)) seen.add(field.slice(1));
  }
  const pids = ps.output.trim().split(/\s+/u);
  return {
    paths,
    complete:
      paths.length > 0 &&
      !output.includes("Permission denied") &&
      pids.every((pid) => pid === String(ps.pid) || pid === String(process.pid) || seen.has(pid)),
  };
}

export function processObservation(source?: () => string[] | View): () => View {
  let result: View | undefined;
  return () => {
    try {
      if (!result) {
        const view = source ? source() : process.platform === "linux" ? linuxPaths() : macPaths();
        result = Array.isArray(view) ? { paths: view, complete: true } : view;
      }
    } catch {
      result = { paths: [], complete: false };
    }
    return result;
  };
}
