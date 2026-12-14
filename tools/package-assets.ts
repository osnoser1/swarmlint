import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";

const pkg = new URL("../packages/swarmready/", import.meta.url);
const dist = new URL("dist/", pkg);
const staging = new URL(".pack/", pkg);

export function stripPackageManifest(manifest: Record<string, unknown>): Record<string, unknown> {
  const result = { ...manifest };
  delete result.scripts;
  delete result.devDependencies;
  delete result.publishConfig;
  return result;
}

if (import.meta.main && process.argv[2] === "--clean") {
  await Promise.all([
    rm(dist, { recursive: true, force: true }),
    rm(staging, { recursive: true, force: true }),
  ]);
} else if (import.meta.main) {
  await cp(new URL("src/policy/", pkg), new URL("policy/", dist), { recursive: true });
  await mkdir(new URL("presets/", staging), { recursive: true });

  const manifest = JSON.parse(await readFile(new URL("package.json", pkg), "utf8")) as Record<
    string,
    unknown
  >;
  const packedManifest = stripPackageManifest(manifest);
  await Promise.all([
    writeFile(new URL("package.json", staging), JSON.stringify(packedManifest, null, 2) + "\n"),
    cp(dist, new URL("dist/", staging), { recursive: true }),
    cp(new URL("../LICENSE", import.meta.url), new URL("LICENSE", staging)),
    cp(new URL("README.md", pkg), new URL("README.md", staging)),
    cp(new URL("presets/base.json", pkg), new URL("presets/base.json", staging)),
    cp(new URL("presets/node-cli.json", pkg), new URL("presets/node-cli.json", staging)),
  ]);
}
