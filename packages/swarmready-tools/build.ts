import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";

import { stripPackageManifest } from "../../tools/package-assets.ts";

if (process.argv.includes("--clean")) {
  for (const path of ["dist", ".pack"]) await rm(path, { recursive: true, force: true });
} else {
  const manifest = JSON.parse(await readFile("package.json", "utf8")) as Record<string, unknown>;
  const types = await readFile("src/evidence/types.ts", "utf8");
  await writeFile(
    "dist/evidence/index.d.ts",
    types +
      "\nexport declare function createEvidenceStore(config?: StoreConfig): EvidenceStore;\n" +
      "export declare function isolateEvidenceEnv(options?: IsolateEvidenceEnvOptions): IsolatedEvidenceEnv;\n" +
      "export declare function loadEvidenceConfig(options?: StoreConfig): StoreConfig;\n" +
      "export declare function runEvidenceCli(argv: readonly string[], options?: EvidenceCliOptions): Promise<EvidenceCliResult>;\n",
  );
  await mkdir(".pack", { recursive: true });
  await writeFile(
    ".pack/package.json",
    JSON.stringify(stripPackageManifest(manifest), null, 2) + "\n",
  );
  await cp("dist", ".pack/dist", { recursive: true });
  await cp("skills", ".pack/skills", { recursive: true });
  await cp("../../LICENSE", ".pack/LICENSE");
  await cp("README.md", ".pack/README.md");
}
