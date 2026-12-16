import { readFile } from "node:fs/promises";

import { parseOptions, printReport, reportCliError } from "./diagnostic.ts";
import { runCommand } from "./git.ts";

const check = "commit-subject";
const defaultUsage =
  "node tools/commit-subject.ts --commit-range <base>..<head> [--pr-title=<title>] | --message <file>";
const mergeUsage = defaultUsage.replace("[--pr-title", "[--allow-merge-commits] [--pr-title");
const conventional = /^([a-z][a-z0-9-]*)(?:\([^()\r\n]+\))?!?: \S/u;
const revert = /^(?:Revert|Reapply) "[^\r\n]+"$/u;
const autosquash = /^(?:fixup|squash|amend)!/u;
const squashPlaceholder = /^(?:<type>: |[^:]+: <subject>$)/u;
const rangeFormat = /^[\w./@{}^~+:-]+\.\.[\w./@{}^~+:-]+$/u;

const autosquashFix = "Fold the temporary commit with git rebase -i --autosquash <base>.";

function squashBranchFix(base: string): string {
  const subjectPath = "git rev-parse --git-path SWARMREADY_SQUASH_MSG";
  // Require a revision even when a failed substitution produces no output.
  const newCommit = `git commit-tree 'HEAD^{tree}' -p "$(git merge-base ${base} HEAD)^{commit}" -F "$(${subjectPath})"`;
  const repair = `git reset --soft "$(${newCommit})^{commit}" && git commit --amend --only --allow-empty --no-edit`;
  return `Replace <type>: <subject> with a valid conventional subject and save it in the file located by ${subjectPath}. On the clean PR branch, run ${repair}`;
}

function typeProblem(subject: string, types: Set<string>): string | undefined {
  if (types.size === 0 || revert.test(subject)) return undefined;
  const type = conventional.exec(subject)?.[1];
  if (type !== undefined && types.has(type)) return undefined;
  return `Use "${[...types][0]}: describe the change" as the subject.`;
}

function rangeProblems(
  range: string,
  title: string | undefined,
  types: Set<string>,
  allowMergeCommits: boolean,
): string[] {
  if (range.startsWith("-") || range.includes("...") || !rangeFormat.test(range)) {
    throw new Error(
      `Supply one base..head range. Usage: ${allowMergeCommits ? mergeUsage : defaultUsage}`,
    );
  }
  const cwd = process.cwd();
  const separator = range.indexOf("..");
  const base = allowMergeCommits
    ? runCommand(
        "git",
        ["rev-parse", "--verify", "--end-of-options", `${range.slice(0, separator)}^{commit}`],
        cwd,
      )
    : undefined;
  const baseRevision = base?.stdout.trim();
  const result =
    base !== undefined && base.status !== 0
      ? base
      : runCommand(
          "git",
          [
            "log",
            "--no-show-signature",
            "--format=%h%x00%P%x00%s",
            "-z",
            "--end-of-options",
            baseRevision === undefined ? range : baseRevision + range.slice(separator),
            "--",
          ],
          cwd,
        );
  if (result.status !== 0) {
    const shallow = runCommand("git", ["rev-parse", "--is-shallow-repository"], cwd);
    if (shallow.status === 0 && shallow.stdout.trim() === "true") {
      throw new Error("Git could not read the range. Run git fetch --unshallow and retry.");
    }
    throw new Error("Git could not read the range. Fetch both endpoints and retry.");
  }
  if (allowMergeCommits && result.stdout === "") {
    return [
      `swarmready-check(${check}): The range has no introduced commits. Verify both endpoints and use git reflog to find the previous tip if the branch was moved.`,
    ];
  }
  const records = result.stdout.split("\0");
  const mergeRepair =
    baseRevision !== undefined &&
    records.some((field, index) => index % 3 === 1 && field.includes(" "))
      ? squashBranchFix(baseRevision)
      : undefined;
  const problems: string[] = [];
  for (let index = 0; index + 2 < records.length; index += 3) {
    const [commit = "", parents = "", subject = ""] = records.slice(index, index + 3);
    const merge = parents.includes(" ");
    let problem: string | undefined;
    if (merge && !allowMergeCommits) {
      problem =
        "Rebase the branch onto the base with git rebase --force-rebase --no-rebase-merges <base> to replay its changes without the merge commit.";
    } else if (autosquash.test(subject)) {
      problem = mergeRepair ?? autosquashFix;
    } else if (allowMergeCommits && squashPlaceholder.test(subject)) {
      problem =
        mergeRepair ??
        "Run git rebase -i <base> and select reword to replace the placeholder with a valid conventional subject.";
    }
    if (problem !== undefined) problems.push(`swarmready-check(${check}): ${commit}: ${problem}`);
  }
  if (problems.length > 0) return problems;
  return squashSubjectProblems(records, title, types);
}

function squashSubjectProblems(
  records: string[],
  title: string | undefined,
  types: Set<string>,
): string[] {
  const commitCount = (records.length - 1) / 3;
  if (types.size === 0 || commitCount === 0) return [];
  const multiple = commitCount > 1;
  if (multiple && title === undefined) {
    throw new Error("Supply --pr-title=<title> to check the squash subject for multiple commits.");
  }
  const problem = typeProblem((multiple ? title : records[2]) ?? "", types);
  if (problem === undefined) return [];
  return [
    multiple
      ? `swarmready-check(${check}): ${problem} Edit the pull request title.`
      : `swarmready-check(${check}): ${records[0]}: ${problem} Run git rebase -i <base> and select reword.`,
  ];
}

function gitConfig(key: string): string {
  return runCommand("git", ["config", "--get", key], process.cwd()).stdout.trim();
}

async function messageProblems(pathname: string): Promise<string[]> {
  const message = await readFile(pathname, "utf8");
  const cleanup = gitConfig("commit.cleanup");
  const comment = gitConfig("core.commentString") || gitConfig("core.commentChar");
  const prefix = comment === "" || comment === "auto" ? "#" : comment;
  const scissors = `${prefix} ------------------------ >8 ------------------------`;
  const lines = message.split(/\r?\n/u);
  const cut = cleanup === "scissors" ? lines.indexOf(scissors) : -1;
  const input = (cut === -1 ? lines : lines.slice(0, cut)).join("\n");
  const args =
    cleanup === "" || cleanup === "default" || cleanup === "strip"
      ? ["-c", `core.commentString=${prefix}`, "stripspace", "--strip-comments"]
      : ["stripspace"];
  const cleaned = runCommand("git", args, process.cwd(), input);
  if (cleaned.status !== 0)
    throw new Error("Git could not clean the message. Check Git and retry.");
  const subject = (cleanup === "verbatim" ? message : cleaned.stdout).split(/\r?\n/u)[0] ?? "";
  return autosquash.test(subject)
    ? [`${check}: ${pathname}: Amend the original commit with git commit --amend.`]
    : [];
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const usage = args.some(
    (arg) => arg === "--allow-merge-commits" || arg.startsWith("--allow-merge-commits="),
  )
    ? mergeUsage
    : defaultUsage;
  const { values } = parseOptions(
    {
      args,
      options: {
        "commit-range": { type: "string" },
        "allow-merge-commits": { type: "boolean", default: false },
        "pr-title": { type: "string" },
        message: { type: "string" },
      },
    },
    usage,
  );
  const range = values["commit-range"];
  const message = values.message;
  const title = values["pr-title"];
  if (
    (range === undefined) === (message === undefined) ||
    (message !== undefined && (title !== undefined || values["allow-merge-commits"]))
  )
    throw new Error(`Usage: ${usage}`);
  const types = new Set(
    (process.env["SWARMREADY_COMMIT_TYPES"] ?? "")
      .split(",")
      .map((type) => type.trim())
      .filter(Boolean),
  );
  const problems =
    message === undefined
      ? rangeProblems(range ?? "", title, types, values["allow-merge-commits"])
      : await messageProblems(message);
  if (problems.length === 0) return;
  printReport({ check, severity: "error", details: problems }, false);
  process.exitCode = 1;
}

if (import.meta.main) {
  await main().catch((error: unknown) => reportCliError(check, error));
}
