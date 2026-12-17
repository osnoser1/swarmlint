import { scannerProgram, runtimeProgram } from "./git-program.ts";
import { observe } from "./git.ts";
import { linuxPaths } from "./linux-process.ts";
import type { Match } from "./mounts.ts";
import { closeInherited, superviseProcess, type Descriptors } from "./supervise-process.ts";
export { linuxPaths };
export interface View {
  paths: string[];
  complete: boolean;
  partial?: boolean;
  failure?: string;
  match?: (target: string, allow?: string[]) => Match;
}
function macTool([name, ...args]: string[], timeout: number) {
  if (name !== "/bin/ps" && name !== "/usr/sbin/lsof") throw new Error("Unknown scanner");
  return observe(scannerProgram(name), args, timeout);
}
export function macPaths(run: typeof macTool = macTool, inspector?: number): View {
  const ps = run(["/bin/ps", "-A", "-o", "pid="], 5000);
  const excluded = inspector === undefined ? [process.pid] : [process.pid, inspector];
  const { output } = run(
    ["/usr/sbin/lsof", "-nP", "-w", "-F0pn", "-p", "^" + excluded.join(",^")],
    5000,
  );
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
      pids.every(
        (pid) => pid === String(ps.pid) || excluded.includes(Number(pid)) || seen.has(pid),
      ),
  };
}

type Scan = Omit<View, "match" | "failure"> & { matches?: (Match | null)[] };

// Match inside the same deadline as the scan. Matching can access the
// filesystem too, for example to check a directory ACL.
function scanBatch(targets: string[], allow: string[] | undefined, inspector: number): Scan {
  const view =
    process.platform === "linux"
      ? linuxPaths(undefined, inspector)
      : macPaths(undefined, inspector);
  if (!view.match) return { paths: view.paths, complete: view.complete };
  const match = view.match;
  return {
    paths: [],
    complete: view.complete,
    partial: view.partial ?? !view.complete,
    matches: targets.map((path) => {
      try {
        return match(path, allow);
      } catch {
        return null;
      }
    }),
  };
}

export const scanFlag = "--worktree-process-scan";
export function writeProcessScan(args: string[], descriptors?: Descriptors): void {
  closeInherited(descriptors);
  const [encoded, ...targets] = args;
  const allow: unknown = JSON.parse(encoded ?? "");
  if (
    (allow !== null &&
      (!Array.isArray(allow) ||
        !allow.every((item: unknown) => typeof item === "string" && item.length > 0))) ||
    targets.some((path) => !path.startsWith("/"))
  )
    throw new SyntaxError("Invalid process scan arguments");
  // Ignore the caller's own references, as when it ran the scan in-process.
  const view = scanBatch(targets, allow ?? undefined, process.ppid);
  process.stdout.write(JSON.stringify(view));
}

const nodeWorker = `
  import(process.argv[1]).then(({writeProcessScan}) => writeProcessScan(process.argv.slice(2)));
`;
const deadline = 2000;
async function batch(targets: string[], allow?: string[]): Promise<View> {
  const data = [JSON.stringify(allow ?? null), ...targets];
  // Native builds re-enter their CLI. Node can load the worker module directly.
  const args =
    process.argv[0] === "scriptc"
      ? [scanFlag, ...data]
      : ["-e", nodeWorker, "--", import.meta.url, ...data];
  const output = await superviseProcess(runtimeProgram(), args, deadline);
  if (!output)
    return {
      paths: [],
      complete: false,
      failure: "Process scan failed or exceeded " + deadline + " ms",
    };
  const { matches, ...view } = JSON.parse(output.toString()) as Scan;
  if (!matches) return view;
  const results = new Map(targets.map((target, i) => [target, matches[i]]));
  return {
    ...view,
    match(target) {
      const result = results.get(target);
      if (!result) throw new Error("Missing process result");
      return result;
    },
  };
}

type Candidates = { target: string | undefined }[];
export function processObservation(
  source?: () => string[] | View,
): (candidates: Candidates, allow?: string[]) => Promise<View> {
  let result: Promise<View> | undefined;
  async function collect(candidates: Candidates, allow?: string[]): Promise<View> {
    try {
      if (!source)
        return await batch(
          candidates.flatMap(({ target }) => (target === undefined ? [] : [target])),
          allow,
        );
      const view = source();
      return Array.isArray(view) ? { paths: view, complete: true } : view;
    } catch {
      return { paths: [], complete: false };
    }
  }
  return (candidates: Candidates, allow?: string[]) => {
    result ??= collect(candidates, allow);
    return result;
  };
}
