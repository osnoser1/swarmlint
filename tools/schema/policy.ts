import { readdir, stat } from "node:fs/promises";
import path from "node:path";

export async function checkPolicyCatalog(root: string): Promise<string[]> {
  const policy = "packages/swarmready/src/policy";
  const errors: string[] = [];
  for (const plugin of await readdir(path.join(root, policy), { withFileTypes: true })) {
    if (!plugin.isDirectory()) continue;
    for (const file of await readdir(path.join(root, policy, plugin.name), {
      withFileTypes: true,
    })) {
      if (!file.isFile() || !file.name.endsWith(".txt")) continue;
      const repair = `${policy}/${plugin.name}/${file.name}`;
      const catalog = `rules/${plugin.name}/${file.name.slice(0, -4)}.md`;
      const exists = await stat(path.join(root, catalog)).then(
        (item) => item.isFile(),
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return false;
          throw error;
        },
      );
      if (!exists)
        errors.push(
          `${repair}:1: swarmready-check(policy): missing catalog entry. Create ${catalog} or rename ${repair} to match an existing entry.`,
        );
    }
  }
  return errors.sort();
}
