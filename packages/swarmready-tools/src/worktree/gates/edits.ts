import { InvalidFilter } from "../tree-config.ts";
import { treeGate } from "../tree.ts";

export const gate = treeGate(
  62,
  ["tracked-edits", "untracked-files"],
  async ({ git, target, command }) => {
    // Status refreshes stale stat data in memory with optional locks off.
    // Porcelain diff can still write the index under the same settings.
    let status: Buffer;
    try {
      status = await git(target, ["status", "--porcelain", "--untracked-files=all", "-z"]);
    } catch (error) {
      // Git accepts a bare required key as true. Only query it for the failing driver.
      const driver =
        error instanceof Error
          ? /^fatal: .*: clean filter '(.*)' failed$/mu.exec(error.message)?.[1]
          : undefined;
      if (
        driver !== undefined &&
        (
          await git(target, [
            "config",
            "--bool",
            "--get",
            "--default",
            "false",
            "filter." + driver + ".required",
          ])
        ).toString() === "true\n"
      )
        throw new InvalidFilter("Required clean filter failed");
      throw error;
    }
    if (!status.length) return undefined;
    return {
      reason: status[0] === "?".charCodeAt(0) ? "untracked-files" : "tracked-edits",
      next:
        "GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 " +
        command +
        " -c core.ignoreCase=false -c core.trustctime=true -c core.checkStat=default -c core.excludesFile=/dev/null -c core.attributesFile=/dev/null --no-optional-locks -c status.showUntrackedFiles=normal -c core.fsmonitor=false status --porcelain --untracked-files=all",
    };
  },
);
