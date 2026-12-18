import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { killActiveCommandGroups, repositoryRoot, runCommand, runCommandAsync } from "./git.ts";

const STRYKER_VERSION = "10.1.1";
const CONTAINERS_FILE = "packages/swarmready-tools/src/worktree/containers.ts";
const LINUX_PROCESS_FILE = "packages/swarmready-tools/src/worktree/linux-process.ts";
const CONTAINERS_TEST = "packages/swarmready-tools/src/worktree/containers.test.ts";
const MOUNTS_TEST = "packages/swarmready-tools/src/worktree/mounts.test.ts";
const TARGET_FILES = [CONTAINERS_FILE, LINUX_PROCESS_FILE] as const;

interface StructuralMutant {
  id: string;
  file: string;
  testFile: string;
  description: string;
  safeReason?: string;
  apply: (source: string) => string;
}

function replaceOnce(source: string, target: string, replacement: string): string {
  const index = source.indexOf(target);
  if (index < 0) throw new Error("Mutant target not found: " + JSON.stringify(target));
  if (source.indexOf(target, index + target.length) >= 0)
    throw new Error("Mutant target is not unique: " + JSON.stringify(target));
  return source.slice(0, index) + replacement + source.slice(index + target.length);
}

const structuralMutants: StructuralMutant[] = [
  // --- containerMounts (containers.ts) ---
  {
    id: "C-sock-slice-first",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "sockets.slice(0, 1): inspect only first socket",
    apply: (s) =>
      replaceOnce(s, "for (const socket of sockets)", "for (const socket of sockets.slice(0, 1))"),
  },
  {
    id: "C-sock-slice-last",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "sockets.slice(-1): inspect only last socket",
    apply: (s) =>
      replaceOnce(s, "for (const socket of sockets)", "for (const socket of sockets.slice(-1))"),
  },
  {
    id: "C-sock-slice-tail",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "sockets.slice(1): skip first socket",
    apply: (s) =>
      replaceOnce(s, "for (const socket of sockets)", "for (const socket of sockets.slice(1))"),
  },
  {
    id: "C-sock-clear",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "sources.clear() at start of each socket (#628)",
    apply: (s) =>
      replaceOnce(
        s,
        "for (const socket of sockets) {",
        "for (const socket of sockets) { sources.clear();",
      ),
  },
  {
    id: "C-lstat-enoent-break",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "break instead of continue on ENOENT lstatSync",
    apply: (s) =>
      replaceOnce(
        s,
        'if (errorCode(error) === "ENOENT") continue;',
        'if (errorCode(error) === "ENOENT") break;',
      ),
  },
  {
    id: "C-lstat-swallow-all",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "continue instead of throwing non-ENOENT lstatSync error",
    apply: (s) => replaceOnce(s, "throw socketAccessError(socket, error);", "continue;"),
  },
  {
    id: "S17-lstat-swallow-later",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "S17: swallow non-ENOENT lstatSync error on later socket once sources.size > 0",
    apply: (s) =>
      replaceOnce(
        s,
        "throw socketAccessError(socket, error);",
        "if (sources.size > 0) continue; throw socketAccessError(socket, error);",
      ),
  },
  {
    id: "S16-query-swallow-later",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "S16: swallow query error on later socket once sources.size > 0",
    apply: (s) =>
      replaceOnce(
        s,
        '    const containers = await query(socket, "/containers/json");',
        '    let containers: unknown; try { containers = await query(socket, "/containers/json"); } catch (error) { if (sources.size > 0) continue; throw error; }',
      ),
  },
  {
    id: "C-containers-nonarray-continue",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "continue instead of throw when /containers/json is not an array",
    apply: (s) =>
      replaceOnce(
        s,
        'throw fail("container runtime socket " + socket + ": missing container list");',
        "continue;",
      ),
  },
  {
    id: "C-containers-nonarray-break",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "break instead of throw when /containers/json is not an array",
    apply: (s) =>
      replaceOnce(
        s,
        'throw fail("container runtime socket " + socket + ": missing container list");',
        "break;",
      ),
  },
  {
    id: "C-ctr-slice-first",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "containers.slice(0, 1): inspect only first container",
    apply: (s) =>
      replaceOnce(
        s,
        "for (const container of containers)",
        "for (const container of containers.slice(0, 1))",
      ),
  },
  {
    id: "C-ctr-slice-last",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "containers.slice(-1): inspect only last container (#628)",
    apply: (s) =>
      replaceOnce(
        s,
        "for (const container of containers)",
        "for (const container of containers.slice(-1))",
      ),
  },
  {
    id: "C-ctr-slice-tail",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "containers.slice(1): skip first container",
    apply: (s) =>
      replaceOnce(
        s,
        "for (const container of containers)",
        "for (const container of containers.slice(1))",
      ),
  },
  {
    id: "C-ctr-clear",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "sources.clear() at start of each container (#628)",
    apply: (s) =>
      replaceOnce(
        s,
        "for (const container of containers) {",
        "for (const container of containers) { sources.clear();",
      ),
  },
  {
    id: "C-ctr-query-swallow-later",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "swallow /containers/<id>/json error on later container when sources.size > 0",
    apply: (s) =>
      replaceOnce(
        s,
        'const { Mounts } = object(socket, await query(socket, "/containers/" + id + "/json"));',
        'let Mounts: unknown; try { ({ Mounts } = object(socket, await query(socket, "/containers/" + id + "/json"))); } catch (error) { if (sources.size > 0) continue; throw error; }',
      ),
  },
  {
    id: "S7-mounts-nonarray-continue",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "S7: continue instead of fail closed when Mounts is not an array",
    apply: (s) =>
      replaceOnce(
        s,
        'throw fail("container runtime socket " + socket + ": missing mount list");',
        "continue;",
      ),
  },
  {
    id: "S7-mounts-nonarray-break",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "S7 variant: break instead of fail closed when Mounts is not an array",
    apply: (s) =>
      replaceOnce(
        s,
        'throw fail("container runtime socket " + socket + ": missing mount list");',
        "break;",
      ),
  },
  {
    id: "S14-empty-mounts-break",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "S14: break container loop on Mounts: []",
    apply: (s) =>
      replaceOnce(
        s,
        "for (const value of Mounts) {",
        "if (Mounts.length === 0) break; for (const value of Mounts) {",
      ),
  },
  {
    id: "C-mounts-slice-first",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "Mounts.slice(0, 1): inspect only first mount (N11e)",
    apply: (s) =>
      replaceOnce(s, "for (const value of Mounts)", "for (const value of Mounts.slice(0, 1))"),
  },
  {
    id: "C-mounts-slice-last",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "Mounts.slice(-1): inspect only last mount",
    apply: (s) =>
      replaceOnce(s, "for (const value of Mounts)", "for (const value of Mounts.slice(-1))"),
  },
  {
    id: "C-mounts-slice-tail",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "Mounts.slice(1): skip first mount",
    apply: (s) =>
      replaceOnce(s, "for (const value of Mounts)", "for (const value of Mounts.slice(1))"),
  },
  {
    id: "C-bind-break",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "break after adding a bind mount",
    apply: (s) =>
      replaceOnce(
        s,
        'if (mount.Type === "bind") sources.add(canonical(socket, mount.Source, "bind source"));',
        'if (mount.Type === "bind") { sources.add(canonical(socket, mount.Source, "bind source")); break; }',
      ),
  },
  {
    id: "S4-volume-skip-when-nonempty",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "S4: ignore volume once sources.size > 0",
    apply: (s) =>
      replaceOnce(
        s,
        'else if (mount.Type === "volume") sources.add(await volume(socket, mount));',
        'else if (mount.Type === "volume") { if (sources.size === 0) sources.add(await volume(socket, mount)); }',
      ),
  },
  {
    id: "S5-volume-break",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "S5: break after a volume mount",
    apply: (s) =>
      replaceOnce(
        s,
        'else if (mount.Type === "volume") sources.add(await volume(socket, mount));',
        'else if (mount.Type === "volume") { sources.add(await volume(socket, mount)); break; }',
      ),
  },
  {
    id: "C-tmpfs-break",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "break on tmpfs mount (#628)",
    apply: (s) =>
      replaceOnce(
        s,
        'else if (mount.Type !== "tmpfs")',
        'else if (mount.Type === "tmpfs") break; else',
      ),
  },
  {
    id: "S9-unknown-type-continue",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "S9: continue instead of fail closed on unknown mount.Type",
    apply: (s) =>
      replaceOnce(
        s,
        'throw fail("container runtime socket " + socket + ": unknown mount type");',
        "continue;",
      ),
  },
  {
    id: "S9-unknown-type-break",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "S9 variant: break instead of fail closed on unknown mount.Type",
    apply: (s) =>
      replaceOnce(
        s,
        'throw fail("container runtime socket " + socket + ": unknown mount type");',
        "break;",
      ),
  },
  {
    id: "C-root-only-single",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "apply source === '/' only when sources.size === 1 (N11d)",
    apply: (s) => replaceOnce(s, 'source === "/" ||', '(source === "/" && sources.size === 1) ||'),
  },
  {
    id: "C-sources-slice-first",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "[...sources].slice(0, 1): match only first collected source",
    apply: (s) => replaceOnce(s, "[...sources].some(", "[...sources].slice(0, 1).some("),
  },
  {
    id: "C-sources-slice-last",
    file: CONTAINERS_FILE,
    testFile: CONTAINERS_TEST,
    description: "[...sources].slice(-1): match only last collected source",
    apply: (s) => replaceOnce(s, "[...sources].some(", "[...sources].slice(-1).some("),
  },

  // --- Final snapshot re-read (linux-process.ts) ---
  {
    id: "L-snap-delete",
    file: LINUX_PROCESS_FILE,
    testFile: MOUNTS_TEST,
    description: "N05: delete final snapshot re-read loop",
    apply: (s) =>
      replaceOnce(
        s,
        `  for (const [file, raw] of snapshots) {
    try {
      if (fs.read(file) !== raw) changed = true;
    } catch {
      changed = true;
    }
  }`,
        "",
      ),
  },
  {
    id: "L-snap-slice-0-1",
    file: LINUX_PROCESS_FILE,
    testFile: MOUNTS_TEST,
    description: "[...snapshots].slice(0, 1): re-read only first snapshot",
    apply: (s) =>
      replaceOnce(
        s,
        "for (const [file, raw] of snapshots)",
        "for (const [file, raw] of [...snapshots].slice(0, 1))",
      ),
  },
  {
    id: "L-snap-slice-0-2",
    file: LINUX_PROCESS_FILE,
    testFile: MOUNTS_TEST,
    description: "N05c: [...snapshots].slice(0, 2): re-read only first two snapshots",
    apply: (s) =>
      replaceOnce(
        s,
        "for (const [file, raw] of snapshots)",
        "for (const [file, raw] of [...snapshots].slice(0, 2))",
      ),
  },
  {
    id: "L-snap-slice-1",
    file: LINUX_PROCESS_FILE,
    testFile: MOUNTS_TEST,
    description: "[...snapshots].slice(1): skip /proc/self/mountinfo",
    apply: (s) =>
      replaceOnce(
        s,
        "for (const [file, raw] of snapshots)",
        "for (const [file, raw] of [...snapshots].slice(1))",
      ),
  },
  {
    id: "L-snap-slice-neg1",
    file: LINUX_PROCESS_FILE,
    testFile: MOUNTS_TEST,
    description: "[...snapshots].slice(-1): re-read only last snapshot",
    apply: (s) =>
      replaceOnce(
        s,
        "for (const [file, raw] of snapshots)",
        "for (const [file, raw] of [...snapshots].slice(-1))",
      ),
  },
  {
    id: "L-snap-slice-neg2",
    file: LINUX_PROCESS_FILE,
    testFile: MOUNTS_TEST,
    description: "[...snapshots].slice(-2): re-read only last two snapshots",
    apply: (s) =>
      replaceOnce(
        s,
        "for (const [file, raw] of snapshots)",
        "for (const [file, raw] of [...snapshots].slice(-2))",
      ),
  },
  {
    id: "L-snap-slice-neg3",
    file: LINUX_PROCESS_FILE,
    testFile: MOUNTS_TEST,
    description: "[...snapshots].slice(-3): re-read only last three snapshots",
    apply: (s) =>
      replaceOnce(
        s,
        "for (const [file, raw] of snapshots)",
        "for (const [file, raw] of [...snapshots].slice(-3))",
      ),
  },
  {
    id: "L-snap-break-unchanged",
    file: LINUX_PROCESS_FILE,
    testFile: MOUNTS_TEST,
    description: "break on first unchanged snapshot",
    apply: (s) =>
      replaceOnce(
        s,
        "if (fs.read(file) !== raw) changed = true;",
        "if (fs.read(file) !== raw) changed = true; else break;",
      ),
  },
  {
    id: "L-snap-break-changed",
    file: LINUX_PROCESS_FILE,
    testFile: MOUNTS_TEST,
    description: "break after changed = true on mismatch",
    safeReason: "equivalent: changed is already true and the loop has no other side effects",
    apply: (s) =>
      replaceOnce(
        s,
        "if (fs.read(file) !== raw) changed = true;",
        "if (fs.read(file) !== raw) { changed = true; break; }",
      ),
  },
  {
    id: "L-snap-catch-break",
    file: LINUX_PROCESS_FILE,
    testFile: MOUNTS_TEST,
    description: "break after changed = true in catch",
    safeReason: "equivalent: changed is already true and the loop has no other side effects",
    apply: (s) =>
      replaceOnce(
        s,
        `    } catch {
      changed = true;
    }`,
        `    } catch {
      changed = true;
      break;
    }`,
      ),
  },
  {
    id: "L-snap-catch-ignore-gone",
    file: LINUX_PROCESS_FILE,
    testFile: MOUNTS_TEST,
    description: "swallow gone (ENOENT/ESRCH/EINVAL) errors in snapshot catch",
    apply: (s) =>
      replaceOnce(
        s,
        `    } catch {
      changed = true;
    }`,
        `    } catch (error) {
      if (!gone(error)) changed = true;
    }`,
      ),
  },
  {
    id: "L-snap-catch-only-gone",
    file: LINUX_PROCESS_FILE,
    testFile: MOUNTS_TEST,
    description: "swallow non-gone errors (e.g. EIO/EACCES) in snapshot catch",
    apply: (s) =>
      replaceOnce(
        s,
        `    } catch {
      changed = true;
    }`,
        `    } catch (error) {
      if (gone(error)) changed = true;
    }`,
      ),
  },
  {
    id: "L-snap-complete-false-diff",
    file: LINUX_PROCESS_FILE,
    testFile: MOUNTS_TEST,
    description: "set complete = false instead of changed = true on diff",
    safeReason: "safe (keeps more): complete = false sets partial = true so the checkout is kept",
    apply: (s) =>
      replaceOnce(
        s,
        "if (fs.read(file) !== raw) changed = true;",
        "if (fs.read(file) !== raw) complete = false;",
      ),
  },
  {
    id: "L-snap-complete-false-catch",
    file: LINUX_PROCESS_FILE,
    testFile: MOUNTS_TEST,
    description: "set complete = false instead of changed = true in catch",
    safeReason: "safe (keeps more): complete = false sets partial = true so the checkout is kept",
    apply: (s) =>
      replaceOnce(
        s,
        `    } catch {
      changed = true;
    }`,
        `    } catch {
      complete = false;
    }`,
      ),
  },
  {
    id: "L-snap-before-inspect",
    file: LINUX_PROCESS_FILE,
    testFile: MOUNTS_TEST,
    description: "N05h: move snapshot re-read before task inspection",
    apply: (s) => {
      const block = `  for (const [file, raw] of snapshots) {
    try {
      if (fs.read(file) !== raw) changed = true;
    } catch {
      changed = true;
    }
  }\n`;
      const without = replaceOnce(s, block, "");
      return replaceOnce(
        without,
        "  for (const { dir, root, cwd, ns, start, files, links } of tasks) {",
        block + "  for (const { dir, root, cwd, ns, start, files, links } of tasks) {",
      );
    },
  },
  {
    id: "L-snap-before-recheck",
    file: LINUX_PROCESS_FILE,
    testFile: MOUNTS_TEST,
    description: "move snapshot re-read before task starttime/ns re-check",
    apply: (s) => {
      const block = `  for (const [file, raw] of snapshots) {
    try {
      if (fs.read(file) !== raw) changed = true;
    } catch {
      changed = true;
    }
  }\n`;
      const without = replaceOnce(s, block, "");
      return replaceOnce(
        without,
        "  for (const { dir, ns, start } of tasks) {",
        block + "  for (const { dir, ns, start } of tasks) {",
      );
    },
  },
];

function createSandbox(root: string, scratch: string, name: string): string {
  const dir = join(scratch, name);
  cpSync(join(root, "package.json"), join(dir, "package.json"));
  cpSync(join(root, "tools"), join(dir, "tools"), { recursive: true });
  cpSync(join(root, "packages"), join(dir, "packages"), { recursive: true });
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"), "dir");
  return dir;
}

function parseSemver(version: string): [number, number, number] {
  const parts = version.split(".").map((part) => Number.parseInt(part, 10));
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

function compareSemver(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function assertNodeEngine(root: string): void {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    engines?: { node?: string };
  };
  const range = pkg.engines?.node;
  if (range === undefined || range === "") return;
  const current = parseSemver(process.versions.node);
  const bounds = range.trim().split(/\s+/u);
  for (const bound of bounds) {
    const match = /^(>=|<=|>|<|=)?(\d+(?:\.\d+){0,2})$/u.exec(bound);
    if (match === null) continue;
    const op = match[1] ?? "=";
    const target = parseSemver(match[2] ?? "0");
    const cmp = compareSemver(current, target);
    const ok =
      (op === ">=" && cmp >= 0) ||
      (op === "<=" && cmp <= 0) ||
      (op === ">" && cmp > 0) ||
      (op === "<" && cmp < 0) ||
      (op === "=" && cmp === 0);
    if (!ok) {
      throw new Error(
        `Node ${process.versions.node} does not satisfy package.json engines.node (${range}). Run with: pnpm exec node tools/worktree-guard-mutations.ts`,
      );
    }
  }
}

interface SandboxTestRun {
  status: number;
  executionError: boolean;
  timedOut: boolean;
  passCount: number;
  failCount: number;
  stderr: string;
}

function parseTapCount(stdout: string, label: "pass" | "fail"): number {
  const match = new RegExp(`^# ${label} (\\d+)$`, "mu").exec(stdout);
  return match === null ? 0 : Number.parseInt(match[1] ?? "0", 10);
}

async function runTestInSandbox(sandbox: string, testFile: string): Promise<SandboxTestRun> {
  const res = await runCommandAsync(
    process.execPath,
    ["--import", "./tools/test-isolation.ts", "--test", "--test-reporter=tap", testFile],
    sandbox,
    60_000,
  );
  return {
    status: res.status,
    executionError: res.executionError,
    timedOut: res.timedOut,
    passCount: parseTapCount(res.stdout, "pass"),
    failCount: parseTapCount(res.stdout, "fail"),
    stderr: res.stderr,
  };
}

interface StructuralResult {
  killed: number;
  survived: StructuralMutant[];
  errored: { mutant: StructuralMutant; detail: string }[];
}

async function runStructural(root: string, scratch: string): Promise<StructuralResult> {
  const originals = new Map<string, string>([
    [CONTAINERS_FILE, readFileSync(join(root, CONTAINERS_FILE), "utf8")],
    [LINUX_PROCESS_FILE, readFileSync(join(root, LINUX_PROCESS_FILE), "utf8")],
  ]);
  const concurrency = 4;
  const sandboxes = Array.from({ length: concurrency }, (_, i) =>
    createSandbox(root, scratch, "sb-" + String(i)),
  );
  const baselineSandbox = sandboxes[0];
  if (baselineSandbox === undefined) throw new Error("Failed to create baseline sandbox");

  // Run unmutated baseline tests in the sandbox before mutating.
  const testFiles = [...new Set(structuralMutants.map((m) => m.testFile))];
  for (const testFile of testFiles) {
    const base = await runTestInSandbox(baselineSandbox, testFile);
    if (
      base.executionError ||
      base.timedOut ||
      base.status !== 0 ||
      base.passCount === 0 ||
      base.failCount > 0
    ) {
      const detail = base.stderr.trim().split("\n").slice(0, 5).join("\n");
      throw new Error(
        `Unmutated baseline failed for ${testFile} (status ${String(base.status)}, pass ${String(base.passCount)}, fail ${String(base.failCount)}). Fix failing tests before running mutations.${detail === "" ? "" : "\n" + detail}`,
      );
    }
  }

  let next = 0;
  let killed = 0;
  const survived: StructuralMutant[] = [];
  const errored: { mutant: StructuralMutant; detail: string }[] = [];

  async function worker(sandbox: string): Promise<void> {
    while (next < structuralMutants.length) {
      const mutant = structuralMutants[next++];
      if (mutant === undefined) break;
      const original = originals.get(mutant.file);
      if (original === undefined) throw new Error("Missing original for " + mutant.file);
      const targetPath = join(sandbox, mutant.file);
      const mutated = mutant.apply(original);
      writeFileSync(targetPath, mutated, "utf8");
      try {
        const res = await runTestInSandbox(sandbox, mutant.testFile);
        if (res.executionError || res.timedOut) {
          errored.push({
            mutant,
            detail: res.timedOut
              ? "timed out"
              : "execution error (status " + String(res.status) + ")",
          });
        } else if (res.status !== 0) {
          if (res.failCount > 0) {
            killed++;
          } else {
            errored.push({
              mutant,
              detail:
                "non-zero exit (" +
                String(res.status) +
                ") with 0 test failures (sandbox/setup error)",
            });
          }
        } else {
          survived.push(mutant);
        }
      } finally {
        writeFileSync(targetPath, original, "utf8");
      }
    }
  }

  await Promise.all(sandboxes.map((sb) => worker(sb)));
  return { killed, survived, errored };
}

interface StrykerMutant {
  id: string;
  mutatorName: string;
  replacement: string;
  status: string;
  location: { start: { line: number; column: number } };
}
interface StrykerReport {
  files: Record<string, { mutants: StrykerMutant[] }>;
}

async function runStryker(root: string, scratch: string): Promise<StrykerReport> {
  const reportPath = join(scratch, "stryker-report.json");
  const configPath = join(scratch, "stryker.json");
  const config = {
    testRunner: "command",
    commandRunner: {
      command:
        "node --import ./tools/test-isolation.ts --test " + CONTAINERS_TEST + " " + MOUNTS_TEST,
    },
    mutate: [CONTAINERS_FILE + ":169-205", LINUX_PROCESS_FILE + ":435-441"],
    ignorePatterns: [".claude", ".agents", "rules", "docs", "changes", "templates"],
    tsconfigFile: "nonexistent-tsconfig.json",
    reporters: ["json"],
    jsonReporter: { fileName: reportPath },
    tempDirName: join(scratch, "stryker-tmp"),
    cleanTempDir: "always",
    coverageAnalysis: "off",
    disableTypeChecks: true,
    concurrency: 4,
  };
  writeFileSync(configPath, JSON.stringify(config, null, 2), "utf8");
  const res = await runCommandAsync(
    "pnpm",
    ["dlx", "@stryker-mutator/core@" + STRYKER_VERSION, "run", configPath],
    root,
    600_000,
  );
  if (res.executionError || res.status !== 0) {
    process.stderr.write(res.stderr);
    throw new Error("StrykerJS exited with status " + String(res.status));
  }
  return JSON.parse(readFileSync(reportPath, "utf8")) as StrykerReport;
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  const runAst = !args.has("--structural-only");
  const runStruct = !args.has("--stryker-only");
  const root = repositoryRoot();
  assertNodeEngine(root);

  // Ensure generated registry is up to date before spawning sandboxes.
  const reg = runCommand(process.execPath, ["packages/swarmready-tools/registry.ts"], root);
  if (reg.status !== 0) {
    process.stderr.write(reg.stderr);
    throw new Error("Failed to generate registry");
  }

  const scratch = mkdtempSync(join(tmpdir(), "guard-mut-"));
  const interrupt = (signal: NodeJS.Signals) => {
    killActiveCommandGroups();
    rmSync(scratch, { recursive: true, force: true });
    process.removeAllListeners(signal);
    process.kill(process.pid, signal);
  };
  const onSigint = () => interrupt("SIGINT");
  const onSigterm = () => interrupt("SIGTERM");
  process.once("SIGINT", onSigint);
  process.once("SIGTERM", onSigterm);

  let unsafeSurvivors = 0;
  let errors = 0;
  try {
    if (runAst) {
      console.log("=== Pass 1: StrykerJS @" + STRYKER_VERSION + " (AST mutators) ===");
      const report = await runStryker(root, scratch);
      for (const target of TARGET_FILES) {
        const data = report.files[target];
        if (data === undefined || data.mutants.length === 0) {
          errors++;
          console.error(
            `[ERROR] StrykerJS generated 0 mutants for ${target}; check mutate line ranges in tools/worktree-guard-mutations.ts.`,
          );
          continue;
        }
        const total = data.mutants.length;
        const killed = data.mutants.filter((m) => m.status === "Killed").length;
        const survivors = data.mutants.filter((m) => m.status !== "Killed");
        unsafeSurvivors += survivors.length;
        console.log(
          `${target}: ${String(killed)}/${String(total)} killed, ${String(survivors.length)} survived`,
        );
        for (const m of survivors) {
          console.log(
            `  [UNSAFE SURVIVED] ${target}:${String(m.location.start.line)}:${String(m.location.start.column)} ${m.mutatorName} -> ${JSON.stringify(m.replacement)}`,
          );
        }
      }
    }
    if (runStruct) {
      console.log("=== Pass 2: #630 structural operators ===");
      const { killed, survived, errored } = await runStructural(root, scratch);
      const unsafe = survived.filter((m) => m.safeReason === undefined);
      unsafeSurvivors += unsafe.length;
      errors += errored.length;
      console.log(
        `Structural: ${String(killed)}/${String(structuralMutants.length)} killed, ${String(survived.length)} survived (${String(unsafe.length)} unsafe, ${String(survived.length - unsafe.length)} safe), ${String(errored.length)} errored`,
      );
      for (const { mutant, detail } of errored) {
        console.error(`  [ERROR] ${mutant.id} (${mutant.file}): ${detail}`);
      }
      for (const m of survived) {
        const tag = m.safeReason === undefined ? "UNSAFE SURVIVED" : "SAFE";
        const suffix = m.safeReason === undefined ? "" : " [" + m.safeReason + "]";
        console.log(`  [${tag}] ${m.id} (${m.file}): ${m.description}${suffix}`);
      }
    }
  } finally {
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
    rmSync(scratch, { recursive: true, force: true });
  }
  if (unsafeSurvivors > 0 || errors > 0) process.exitCode = 1;
}

await main();
