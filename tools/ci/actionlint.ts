import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

const version = "1.7.12";
const checksums: Record<string, string> = {
  linux_amd64: "8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8",
  linux_arm64: "325e971b6ba9bfa504672e29be93c24981eeb1c07576d730e9f7c8805afff0c6",
  darwin_amd64: "5b44c3bc2255115c9b69e30efc0fecdf498fdb63c5d58e17084fd5f16324c644",
  darwin_arm64: "aba9ced2dee8d27fecca3dc7feb1a7f9a52caefa1eb46f3271ea66b6e0e6953f",
};

function verified(bytes: Buffer, checksum: string): boolean {
  return createHash("sha256").update(bytes).digest("hex") === checksum;
}

async function download(archive: string, checksum: string): Promise<Buffer> {
  const url = `https://github.com/rhysd/actionlint/releases/download/v${version}/${archive}`;
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`HTTP ${response.status} downloading ${archive}`);
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      if (!verified(bytes, checksum)) throw new Error(`SHA-256 mismatch for ${archive}`);
      return bytes;
    } catch (error) {
      if (attempt === 3) throw error;
    }
  }
}

async function archivePath(cache: string, scratch: string): Promise<string> {
  const platform = `${process.platform}_${process.arch === "x64" ? "amd64" : process.arch}`;
  const checksum = checksums[platform];
  if (checksum === undefined) throw new Error(`unsupported actionlint platform ${platform}`);
  const archive = `actionlint_${version}_${platform}.tar.gz`;
  const cached = path.join(cache, archive);
  const bytes = await readFile(cached).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  // Extract the bytes we verified, even when another process replaces the cache entry.
  const input = path.join(scratch, archive);
  if (bytes !== undefined && verified(bytes, checksum)) {
    await writeFile(input, bytes);
  } else {
    await writeFile(input, await download(archive, checksum));
    const staging = path.join(scratch, "download");
    await copyFile(input, staging);
    await rename(staging, cached);
  }
  return input;
}

async function lint(): Promise<void> {
  const cache =
    process.env.SWARMREADY_ACTIONLINT_CACHE ??
    path.join(homedir(), ".cache", "swarmready-actionlint");
  await mkdir(cache, { recursive: true });
  const scratch = await mkdtemp(path.join(cache, ".run-"));
  try {
    const archive = await archivePath(cache, scratch);
    const extraction = spawnSync("tar", ["-xzf", archive, "-C", scratch, "actionlint"], {
      encoding: "utf8",
    });
    if (extraction.status !== 0)
      throw new Error(extraction.error?.message ?? extraction.stderr.trim());
    const result = spawnSync(
      path.resolve(scratch, "actionlint"),
      ["-shellcheck=", "-pyflakes=", "-no-color", "-oneline"],
      { encoding: "utf8" },
    );
    const output = [result.stdout, result.stderr].join("\n").trim();
    if (
      result.error !== undefined ||
      result.signal !== null ||
      (result.status !== 0 && output === "")
    ) {
      throw new Error(
        result.error?.message ?? `actionlint exited with ${result.signal ?? result.status}`,
      );
    }
    for (const line of output.split("\n").filter(Boolean)) {
      console.error(
        `${line}. Correct the reported workflow syntax or expression, then run node tools/ci/actionlint.ts.`,
      );
    }
    process.exitCode = result.status ?? 1;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  await lint().catch((error: unknown) => {
    console.error(
      `tools/ci/actionlint.ts:1: ${String(error).replaceAll(/\s+/gu, " ")}. Run pnpm check with tar and GitHub release access on Linux or macOS (x64 or ARM64).`,
    );
    process.exitCode = 1;
  });
}
