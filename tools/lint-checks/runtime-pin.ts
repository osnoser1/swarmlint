import { readFile } from "node:fs/promises";

const root = new URL("../../", import.meta.url);

async function read(pathname: string): Promise<string> {
  return readFile(new URL(pathname, root), "utf8");
}

function report(pathname: string, problem: string, fix: string): void {
  console.error(`${pathname}:1: swarmready-lint(runtime-pin): ${problem}. ${fix}`);
  process.exitCode = 1;
}

async function main(): Promise<void> {
  const version = (await read(".nvmrc")).trim();
  const isPinned = /^26\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u.test(version);
  if (!isPinned) {
    report(
      ".nvmrc",
      "missing an exact Node 26 pin",
      "Set .nvmrc to a Node 26 version such as 26.15.0.",
    );
    return;
  }

  const manifest = JSON.parse(await read("package.json")) as {
    devEngines?: { runtime?: { name?: string; version?: string; onFail?: string } };
    engines?: { node?: string };
  };
  const runtime = manifest.devEngines?.runtime;
  if (runtime?.name !== "node" || runtime.version !== version || runtime.onFail !== "download") {
    report(
      "package.json",
      "devEngines.runtime differs from the Node pin",
      `Set devEngines.runtime to {"name":"node","version":"${version}","onFail":"download"}.`,
    );
  }

  const range = `>=${version} <27`;
  if (manifest.engines?.node !== range) {
    report(
      "package.json",
      "engines.node differs from the Node pin",
      `Set engines.node to "${range}".`,
    );
  }

  const workspace = await read("pnpm-workspace.yaml");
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

  if (process.versions.node !== version) {
    report(
      ".nvmrc",
      `running Node ${process.versions.node}; expected ${version}`,
      "Run nvm install && nvm use, then rerun pnpm lint.",
    );
  }
}

await main().catch((error: unknown) => {
  report(
    "tools/lint-checks/runtime-pin.ts",
    error instanceof Error ? error.message : String(error),
    "Restore readable .nvmrc, package.json (valid JSON), and pnpm-workspace.yaml files, then rerun pnpm lint.",
  );
});
