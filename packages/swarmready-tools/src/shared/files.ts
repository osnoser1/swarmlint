import { randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

export function readOptional(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export function atomicWrite(
  path: string,
  data: string | Uint8Array,
  mode: "replace" | "create" = "replace",
): boolean {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = join(dir, "." + randomUUID());
  const fd = openSync(temp, "wx", 0o600);
  let renamed = false;
  try {
    try {
      writeFileSync(fd, data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (mode === "create") {
      try {
        linkSync(temp, path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
        throw error;
      }
    } else {
      renameSync(temp, path);
      renamed = true;
    }
    const parent = openSync(dir, "r");
    try {
      fsyncSync(parent);
    } finally {
      closeSync(parent);
    }
    return true;
  } finally {
    if (!renamed) unlinkSync(temp);
  }
}
