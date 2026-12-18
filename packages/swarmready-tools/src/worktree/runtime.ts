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

export function supportedRuntime(facts: RuntimeFacts = currentRuntime()): boolean {
  const { argv0, versions } = facts;
  const [major = NaN, minor = NaN] = String(versions.node).split(".").map(Number);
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

// The launcher runs this text with `node -e`. It exits 0 when the predicate
// passes, and otherwise prints describeRuntime() and exits 1. The launcher
// test asserts the launcher carries this exact text and that it agrees with
// supportedRuntime() and describeRuntime().
export const runtimeProbe =
  'const v=process.versions,[a,b]=String(v.node).split(".").map(Number),' +
  'ok=process.argv[0]!=="scriptc"&&v.bun===undefined&&v.deno===undefined&&(a>22||a===22&&b>=17);' +
  'if(!ok)process.stdout.write(process.argv[0]==="scriptc"?"the native build":' +
  'v.bun!==undefined?"Bun "+v.bun:v.deno!==undefined?"Deno "+v.deno:"Node.js "+v.node);' +
  "process.exit(ok?0:1)";
