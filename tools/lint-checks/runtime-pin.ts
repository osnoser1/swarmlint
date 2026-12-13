import { readFile } from "node:fs/promises";

const root = new URL("../../", import.meta.url);

function diagnostic(pathname: string, problem: string, fix: string): string {
  return `${pathname}:1: swarmready-lint(runtime-pin): ${problem}. ${fix}`;
}

type Manifest = {
  devEngines?: { runtime?: { name?: string; version?: string; onFail?: string } };
  engines?: { node?: string };
};

export function checkRuntimePin({
  nvmrc,
  packageJson,
  workspace,
  activeNode,
}: {
  nvmrc: string;
  packageJson: string;
  workspace: string;
  activeNode: string;
}): string[] {
  const version = nvmrc.trim();
  const major = /^(0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u.exec(version)?.[1];
  if (major === undefined) {
    return [
      diagnostic(
        ".nvmrc",
        "missing an exact Node version",
        "Set .nvmrc to an exact Node version such as 26.15.0.",
      ),
    ];
  }

  const errors: string[] = [];
  function report(pathname: string, problem: string, fix: string): void {
    errors.push(diagnostic(pathname, problem, fix));
  }

  let manifest: Manifest | null;
  try {
    manifest = JSON.parse(packageJson) as Manifest | null;
  } catch {
    return [
      diagnostic(
        "package.json",
        "invalid JSON",
        "Restore valid JSON in package.json, then rerun pnpm lint.",
      ),
    ];
  }
  const runtime = manifest?.devEngines?.runtime;
  if (runtime?.name !== "node" || runtime.version !== version || runtime.onFail !== "download") {
    report(
      "package.json",
      "devEngines.runtime differs from the Node pin",
      `Set devEngines.runtime to {"name":"node","version":"${version}","onFail":"download"}.`,
    );
  }

  const range = `>=${version} <${BigInt(major) + 1n}`;
  if (manifest?.engines?.node !== range) {
    report(
      "package.json",
      "engines.node differs from the Node pin",
      `Set engines.node to "${range}".`,
    );
  }

  // Read the block-style allowBuilds map used by this workspace.
  const allowBuilds =
    /^allowBuilds:[ \t]*(?:#.*)?\r?\n((?:[ \t]+[^\n]*\n?|\r?\n|#[^\n]*\n?)*)/mu.exec(
      workspace,
    )?.[1] ?? "";
  const nodeBuilds = [
    ...allowBuilds.matchAll(/^[ \t]+["']?node@runtime:([^"'\s]+)["']?:[ \t]*([^\s#]+)?/gmu),
  ];
  if (nodeBuilds.length !== 1 || nodeBuilds[0]?.[1] !== version || nodeBuilds[0][2] !== "true") {
    report(
      "pnpm-workspace.yaml",
      "allowBuilds differs from the Node pin",
      `Keep exactly one Node runtime entry under allowBuilds: node@runtime:${version}: true.`,
    );
  }

  if (activeNode !== version) {
    report(
      ".nvmrc",
      `running Node ${activeNode}; expected ${version}`,
      "Run pnpm lint to use the pinned runtime. Alternatively, run nvm install && nvm use before invoking the check directly.",
    );
  }
  return errors;
}

async function read(pathname: string): Promise<string> {
  try {
    return await readFile(new URL(pathname, root), "utf8");
  } catch {
    throw new Error(
      diagnostic(
        pathname,
        "could not read file",
        `Restore a readable ${pathname}, then rerun pnpm lint.`,
      ),
    );
  }
}

async function main(): Promise<void> {
  const nvmrc = await read(".nvmrc");
  const packageJson = await read("package.json");
  const workspace = await read("pnpm-workspace.yaml");
  const errors = checkRuntimePin({
    nvmrc,
    packageJson,
    workspace,
    activeNode: process.versions.node,
  });
  for (const error of errors) console.error(error);
  if (errors.length > 0) process.exitCode = 1;
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
