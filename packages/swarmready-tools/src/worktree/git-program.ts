import { accessSync, constants, statSync } from "node:fs";
import { isAbsolute } from "node:path";

// A relative or empty entry before Git makes the selection depend on the
// checkout. Leave it unconfirmed. Append the file name as written so access,
// stat and exec follow the same components, including a symlink before "..".
export function gitProgram(): string | undefined {
  for (const dir of (process.env.PATH ?? "").split(":")) {
    if (!isAbsolute(dir)) return undefined;
    const candidate = dir + "/git";
    try {
      accessSync(candidate, constants.X_OK);
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // Advance past entries that do not provide an executable file.
    }
  }
  return undefined;
}
