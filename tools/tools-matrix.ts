import { readFileSync } from "node:fs";

interface Job {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  steps?: readonly { conclusion: string | null }[];
}

type JobPages = readonly { jobs: readonly Job[] }[];

// Two macOS images each run the three runtimes from tools-matrix.yml.
const expectedMacOSLegs = 6;

function macOSJobs(pages: JobPages) {
  const current = new Map<string, Job>();
  for (const { jobs } of pages) {
    for (const job of jobs) {
      if (!job.name.startsWith("matrix / macos-")) continue;
      // Failed-job reruns keep jobs from earlier attempts that were not retried.
      const previous = current.get(job.name);
      if (previous === undefined || job.id > previous.id) current.set(job.name, job);
    }
  }
  return [...current.values()];
}

function requireMacOS(pages: JobPages) {
  const jobs = macOSJobs(pages);
  return (
    jobs.length === expectedMacOSLegs &&
    jobs.every((job) => job.status === "completed" && job.conclusion === "success")
  );
}

function classifyMacOS(pages: JobPages) {
  const failed = [];
  const runnerFailures = [];
  for (const job of macOSJobs(pages)) {
    if (job.conclusion === "cancelled") {
      runnerFailures.push(job.name);
    } else if (job.conclusion === "failure" || job.conclusion === "timed_out") {
      if (job.steps?.some((step) => step.conclusion === "failure") === true) {
        failed.push(job.name);
      } else {
        runnerFailures.push(job.name);
      }
    }
  }
  return { failed, runnerFailures };
}

if (import.meta.main) {
  const pages = JSON.parse(readFileSync(0, "utf8")) as JobPages;
  if (process.argv[2] === "require-macos") {
    if (!requireMacOS(pages)) {
      console.error(
        `::error::Expected ${expectedMacOSLegs} successful macOS jobs. Inspect the matrix, then run gh run rerun ${process.env.GITHUB_RUN_ID} --failed.`,
      );
      process.exitCode = 1;
    }
  } else if (process.argv[2] === "classify-macos") {
    console.log(JSON.stringify(classifyMacOS(pages)));
  } else {
    console.error(
      "Use require-macos or classify-macos with the paginated Actions jobs JSON on stdin.",
    );
    process.exitCode = 1;
  }
}
