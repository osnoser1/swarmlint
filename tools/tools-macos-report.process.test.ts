import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";

import { runCommand } from "./git.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const workflow = parse(
  readFileSync(new URL("../.github/workflows/tools-main.yml", import.meta.url), "utf8"),
) as { jobs: { "report-macos": { steps: { run?: string }[] } } };
const reporter = workflow.jobs["report-macos"].steps.find((step) => step.run !== undefined)?.run;
const bot = { login: "github-actions[bot]" };
const title = "macOS tools validation failed on main";
const firstCommit = "a".repeat(40);
const nextCommit = "b".repeat(40);

// Job and check-run annotations from Actions run 50160108816.
const timeout = {
  id: 154680524554,
  check_run_url: "https://api.github.com/repos/swarm-ax/swarmready/check-runs/154680524554",
  name: "matrix / macos-15-intel / bun",
  status: "completed",
  conclusion: "cancelled",
  steps: [
    { name: "Set up job", conclusion: "success" },
    { name: 'Run echo "leg macos-15-intel bun"', conclusion: "success" },
    { name: "Failing step", conclusion: "skipped" },
    { name: "Hanging step", conclusion: "cancelled" },
    { name: "Complete job", conclusion: "success" },
  ],
};
const timeoutAnnotations = [
  {
    path: ".github",
    annotation_level: "failure",
    title: "",
    message: "The job has exceeded the maximum execution time of 1m0s",
  },
  {
    path: ".github",
    annotation_level: "failure",
    title: "",
    message: "The operation was canceled.",
  },
];

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "tools-macos-report-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "gh"),
    [
      "#!/usr/bin/env bash",
      "set -eu",
      'printf "%s\\n" "$*" >> "$FIXTURE/requests"',
      "if [[ $1 == issue ]]; then",
      '  printf "%s\\n" "$2" >> "$FIXTURE/writes"',
      '  cp "${!#}" "$FIXTURE/body"',
      "  exit 0",
      "fi",
      'case "${!#}" in',
      '  */actions/runs/*/jobs\\?*) cat "$FIXTURE/jobs.json" ;;',
      "  */check-runs/*/annotations\\?*)",
      "    endpoint=${!#}; endpoint=${endpoint%/annotations*}; check=${endpoint##*/}",
      '    cat "$FIXTURE/annotations-$check.json" ;;',
      '  */issues/*/comments\\?*) cat "$FIXTURE/comments.json" ;;',
      '  */issues\\?*) cat "$FIXTURE/issues.json" ;;',
      "  *) exit 3 ;;",
      "esac",
    ].join("\n"),
    { mode: 0o755 },
  );
  const json = (file: string, value: object) =>
    writeFileSync(join(dir, `${file}.json`), JSON.stringify(value));
  function run(jobs: readonly object[], sha = firstCommit) {
    assert.ok(reporter !== undefined);
    json("jobs", [{ jobs }]);
    for (const file of ["writes", "requests", "body", "summary"]) {
      writeFileSync(join(dir, file), "");
    }
    const result = runCommand(
      "env",
      [
        `PATH=${bin}${delimiter}${process.env.PATH ?? ""}`,
        `FIXTURE=${dir}`,
        `RUNNER_TEMP=${dir}`,
        `GITHUB_STEP_SUMMARY=${join(dir, "summary")}`,
        "GITHUB_REPOSITORY=swarm-ax/swarmready",
        "GITHUB_SERVER_URL=https://github.com",
        "GITHUB_RUN_ID=50160108816",
        "GITHUB_RUN_ATTEMPT=2",
        `GITHUB_SHA=${sha}`,
        "bash",
        "-e",
        "-c",
        reporter,
      ],
      root,
    );
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return {
      writes: readFileSync(join(dir, "writes"), "utf8").trim(),
      requests: readFileSync(join(dir, "requests"), "utf8"),
      body: readFileSync(join(dir, "body"), "utf8"),
      summary: readFileSync(join(dir, "summary"), "utf8"),
      stderr: result.stderr,
    };
  }
  json("issues", [[]]);
  json("comments", [[]]);
  return { run, json };
}

await test("the main reporter files a cancelled execution timeout and reports confirmed runner failures separately", (t) => {
  const { run, json } = fixture(t);
  // Put the timeout and its generic cancellation on separate pages to exercise pagination.
  json(
    `annotations-${timeout.id}`,
    timeoutAnnotations.map((annotation) => [annotation]),
  );
  const lost = {
    id: 104,
    check_run_url: "https://api.github.com/repos/swarm-ax/swarmready/check-runs/105",
    name: "matrix / macos-15 / bun",
    status: "completed",
    conclusion: "failure",
    steps: [],
  };
  const unacquired = {
    id: 106,
    name: "matrix / macos-15 / 26.15.0",
    status: "completed",
    conclusion: "cancelled",
    steps: [],
  };
  json("annotations-105", [
    [
      {
        annotation_level: "failure",
        // GitHub names the runner after a colon.
        message:
          "The hosted runner: GitHub Actions 15 lost communication with the server. Anything in your workflow that terminates the runner process, starves it for CPU/Memory, or blocks its network access can cause this error.",
      },
    ],
  ]);
  json("annotations-106", [
    [
      {
        annotation_level: "failure",
        message: "The job was not acquired by Runner of type hosted even after multiple attempts",
      },
    ],
  ]);

  const runnerOnly = run([lost, unacquired]);
  assert.equal(runnerOnly.writes, "");
  assert.ok(runnerOnly.summary.includes(lost.name));
  assert.ok(runnerOnly.summary.includes(unacquired.name));
  assert.match(runnerOnly.summary, /gh run rerun 50160108816 --failed/u);
  assert.match(runnerOnly.requests, /check-runs\/105\/annotations/u);
  assert.doesNotMatch(runnerOnly.requests, /check-runs\/104\/annotations/u);

  const mixed = run([lost, unacquired, timeout]);
  assert.equal(mixed.writes, "create");
  assert.ok(mixed.body.includes(timeout.name));
  assert.ok(!mixed.body.includes(lost.name) && !mixed.body.includes(unacquired.name));
  assert.ok(!mixed.summary.includes(timeout.name));
  assert.ok(mixed.requests.includes(`check-runs/${timeout.id}/annotations`));
  assert.ok(mixed.body.includes(firstCommit));
  assert.match(mixed.body, /actions\/runs\/50160108816\/attempts\/2/u);
});

await test("unknown cancellation and unavailable annotations still report macOS failures", (t) => {
  const { run, json } = fixture(t);
  json(`annotations-${timeout.id}`, [[timeoutAnnotations[1]]]);
  const unknown = run([timeout]);
  assert.equal(unknown.writes, "create");
  assert.ok(unknown.body.includes(timeout.name));
  const unavailable = run([{ ...timeout, id: 444, check_run_url: undefined }]);
  assert.equal(unavailable.writes, "create");
  assert.match(unavailable.stderr, /Could not read check-run annotations for job 444/u);
  assert.equal(unavailable.summary, "");
});

await test("the main reporter comments on the same open issue across commits and deduplicates each commit", (t) => {
  const { run, json } = fixture(t);
  const failing = { ...timeout, id: 18, conclusion: "failure", steps: [{ conclusion: "failure" }] };
  const recovered = { ...failing, id: 19, name: "matrix / macos-15 / bun" };
  const jobs = [
    failing,
    recovered,
    { ...recovered, id: 20, conclusion: "success" },
    { ...failing, id: 21, name: "matrix / ubuntu-24.04 / bun" },
  ];
  json("issues", [[{ number: 15, title, state: "open", pull_request: {} }]]);
  const first = run(jobs);
  assert.equal(first.writes, "create");
  assert.ok(first.body.includes(failing.name));
  assert.ok(!first.body.includes(recovered.name));
  assert.ok(!first.body.includes("matrix / ubuntu"));
  const issue = { number: 12, title, state: "open", body: first.body, user: bot, comments: 0 };
  json("issues", [[issue]]);
  assert.equal(run(jobs).writes, "");
  const next = run(jobs, nextCommit);
  assert.equal(next.writes, "comment");
  assert.match(next.requests, /issue comment 12\b/u);
  assert.ok(next.body.includes(nextCommit));
  assert.match(next.body, /actions\/runs\/50160108816\/attempts\/2/u);

  json("issues", [[{ ...issue, comments: 1 }]]);
  json("comments", [[{ body: next.body, user: bot }]]);
  assert.equal(run(jobs, nextCommit).writes, "");
  json("issues", [[{ ...issue, state: "closed", comments: 1 }]]);
  assert.equal(run(jobs, nextCommit).writes, "");
  assert.equal(run(jobs, "c".repeat(40)).writes, "create");
});
