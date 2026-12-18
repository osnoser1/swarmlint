// One runtime predicate for the launcher, nodeProgram() and worktree retire.
// Node.js 22.17.0 or later passes. The native build, Bun and Deno fail even
// behind a `node` name, and a real Node.js named `nodejs` passes.
export const minimumNode = "22.17.0";

export interface RuntimeFacts {
  readonly argv0: string | undefined;
  readonly versions: {
    readonly node?: string | undefined;
    readonly bun?: string | undefined;
    readonly deno?: string | undefined;
  };
}

export function currentRuntime(): RuntimeFacts {
  const versions = process.versions as RuntimeFacts["versions"];
  return {
    argv0: process.argv[0],
    versions: { node: versions.node, bun: versions.bun, deno: versions.deno },
  };
}

// Only a plain release version counts, such as 22.17.0 or 26.0.0-rc.1.
const versionPattern = /^(\d+)\.(\d+)\.\d+(?:[-+][\w.-]*)?$/u;

export function supportedRuntime(facts: RuntimeFacts = currentRuntime()): boolean {
  const { argv0, versions } = facts;
  const match = versionPattern.exec(String(versions.node));
  const major = Number(match?.[1] ?? NaN),
    minor = Number(match?.[2] ?? NaN);
  return (
    argv0 !== "scriptc" &&
    versions.bun === undefined &&
    versions.deno === undefined &&
    (major > 22 || (major === 22 && minor >= 17))
  );
}

// Names the runtime for a runtime-unsupported message. Matches the launcher probe.
export function describeRuntime(facts: RuntimeFacts = currentRuntime()): string {
  const { argv0, versions } = facts;
  if (argv0 === "scriptc") return "the native build";
  if (versions.bun !== undefined) return "Bun " + versions.bun;
  if (versions.deno !== undefined) return "Deno " + versions.deno;
  return "Node.js " + String(versions.node);
}

// What the probe prints when the predicate passes. Only evaluated JavaScript
// prints it: the probe text holds 22*17, never the product, so a shim that
// exits 0 or echoes its arguments cannot match.
export const runtimeSentinel = "swarmready-node-374";

// The launcher runs this text with `node -e`. When the predicate passes it
// prints runtimeSentinel and exits 0; otherwise it prints describeRuntime()
// and exits 1. It sets exitCode instead of calling exit, so the output
// reaches a pipe on every platform. The launcher test asserts the launcher
// carries this exact text and that it agrees with supportedRuntime() and
// describeRuntime().
export const runtimeProbe =
  "const v=process.versions,m=/^(\\d+)\\.(\\d+)\\.\\d+(?:[-+][\\w.-]*)?$/u.exec(String(v.node))," +
  "a=Number(m?m[1]:NaN),b=Number(m?m[2]:NaN)," +
  'ok=process.argv[0]!=="scriptc"&&v.bun===undefined&&v.deno===undefined&&(a>22||a===22&&b>=17);' +
  'process.stdout.write(ok?"swarmready-node-"+22*17:process.argv[0]==="scriptc"?"the native build":' +
  'v.bun!==undefined?"Bun "+v.bun:v.deno!==undefined?"Deno "+v.deno:"Node.js "+v.node);' +
  "process.exitCode=ok?0:1";
