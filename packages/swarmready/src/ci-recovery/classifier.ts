import { stripVTControlCharacters } from "node:util";

const precedence = [
  "infrastructure",
  "environment",
  "intermittent-test",
  "functional-defect",
] as const;

export type FailureClass = (typeof precedence)[number];

export interface FailureSignature {
  readonly id: string;
  readonly classification: FailureClass;
  readonly pattern: RegExp;
}

export interface FailureSample {
  readonly complete: boolean;
  readonly logs: readonly (string | null)[];
  readonly jobSteps?: readonly (readonly (JobStep | null)[])[];
}

export interface JobStep {
  readonly name: string;
  readonly number: number;
  readonly status: string;
  readonly conclusion: string | null;
  readonly started_at: string | null;
  readonly completed_at: string | null;
}

export interface FailureResult {
  readonly classification: FailureClass;
  readonly complete: boolean;
  readonly signatures: readonly string[];
  readonly testIds: readonly string[];
  readonly summary: string;
}

const signatures: readonly FailureSignature[] = [
  {
    id: "registry-connection",
    classification: "infrastructure",
    pattern:
      /^Error response from daemon: (?:Get|Head)[^\r\n]{0,2048}(?:connection reset by peer|TLS handshake timeout|(?:502|503|504) (?:Bad Gateway|Service Unavailable|Gateway Timeout))\s*$/iu,
  },
  {
    id: "runner-communication",
    classification: "infrastructure",
    pattern:
      /^The (?:self-hosted|hosted) runner (?:lost communication|lost connection|stopped communicating) with (?:the server|GitHub)\b/iu,
  },
  {
    id: "npm-connection",
    classification: "infrastructure",
    pattern: /^npm (?:error|ERR!) code (?:ECONNRESET|ETIMEDOUT)\s*$/iu,
  },
  {
    id: "disk-full",
    classification: "environment",
    pattern: /^(?:(?:Error: )?ENOSPC: |write [^:]{1,512}: )?no space left on device\b/iu,
  },
  {
    id: "runner-oom",
    classification: "environment",
    pattern: /^The container terminated with reason OOMKilled\s*$/iu,
  },
  {
    id: "confirmed-test-retry",
    classification: "intermittent-test",
    pattern: /^SWARMREADY_INTERMITTENT_TEST (?<testId>\S+)\s*$/u,
  },
];

const timestamp = /^\uFEFF?(?:(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d+)?Z )?/u;
const errorPrefix = "##[error]";
const runGroup = "##[group]Run ";
const postCleanup = "Post job cleanup.";
const jobCleanup = "Cleaning up orphan processes";
const nonzeroExit = /^Process completed with exit code -?[1-9]\d*\.?\s*$/u;
const functionalFailure =
  /^\s*(?:AssertionError\b|not ok \d+\b|FAIL\s+|\d+ tests? failed\b|(?:ℹ fail [1-9]\d*|[1-9]\d* failed)\s*$)/u;
const pytestFailure =
  /^\s*(?:FAILED (?:\S+?::\S|.+?\.py(?:\s|$))|={2,} +[1-9]\d* failed\b[^=]*={2,}\s*$|[1-9]\d* failed(?:, \d+ [a-z]+)* in \d+\.\d+s(?: \([\d:]+\))?\s*$)/u;
const pytestAssertion = /^\s*E[ \t]+(?:assert|AssertionError)\b/u;
const pytestRerunHeading = /^=+ rerun test summary info =+$/u;
const pytestPassesHeading = /^=+ PASSES =+$/u;
const pytestRerun = /^RERUN .+?::\S/u;
const pytestRerunBoundary =
  /^(?:={2,}|(?:FAILED|PASSED|ERROR|SKIPPED|XFAIL|XPASS) |\d+ [a-z]+(?:, \d+ [a-z]+)* in \d|no tests ran in )/u;
const pytestPassingProgress = /^(?:\S+ )?([.R]*\.)[ \t]+\[100%\]$/u;
const nativePythonAssertion = /^AssertionError(?::|$)/u;
const nativeTracebackLine =
  /^(?: {2}|[\w.]+(?:Error|Exception)(?::|$)|During handling of the above exception, another exception occurred:$|The above exception was the direct cause of the following exception:$)/u;
const pytestAssertionLocation = /^(.+):\d+: AssertionError$/u;
const stableTestId = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/u;

interface LogStep {
  readonly header: string;
  readonly time: number;
  readonly output: string[];
  hasError: boolean;
}

function logSteps(log: string, hasTimeline: boolean): LogStep[] | null {
  const steps: LogStep[] = [];
  let step: LogStep | undefined;
  let headerOpen = false;
  let ended = false;
  for (const raw of log.split(/\r?\n/u)) {
    const prefix = timestamp.exec(raw);
    const line = raw.slice(prefix?.[0].length ?? 0);
    const startsRun = line.startsWith(runGroup);
    if (startsRun || line === postCleanup || line === jobCleanup) {
      if (headerOpen || ended) return null;
      if (line === jobCleanup) {
        ended = true;
        step = undefined;
      } else {
        step = {
          header: line,
          time: Date.parse(`${prefix?.[1]}Z`),
          output: [],
          hasError: false,
        };
        steps.push(step);
        headerOpen = startsRun;
      }
    } else if (headerOpen) {
      headerOpen = line !== "##[endgroup]";
    } else if (line.trim() !== "" && !line.startsWith("##[group]") && line !== "##[endgroup]") {
      const isError = line.startsWith(errorPrefix);
      const message = isError ? line.slice(errorPrefix.length) : line;
      const isFailure = isError || nonzeroExit.test(message);
      if (step === undefined && isFailure) return null;
      if (step !== undefined) {
        step.hasError ||= isFailure;
        step.output.push(message);
      }
    }
  }
  return headerOpen || (hasTimeline && !ended) ? null : steps;
}

function failedLogSteps(log: string, timeline: readonly (JobStep | null)[] | undefined): LogStep[] {
  const steps = logSteps(log, timeline !== undefined);
  if (steps === null) return [];
  if (timeline === undefined) {
    if (steps.some(({ header, hasError }) => header.startsWith(runGroup) && !hasError)) return [];
    return steps.filter(({ hasError }) => hasError);
  }

  // The jobs API supplies conclusions and execution order, including steps with custom names.
  let previousNumber = 0;
  let index = 0;
  const failing: LogStep[] = [];
  for (const [position, step] of timeline.entries()) {
    if (
      step === null ||
      typeof step.name !== "string" ||
      !Number.isSafeInteger(step.number) ||
      step.number <= previousNumber ||
      step.status !== "completed"
    )
      return [];
    previousNumber = step.number;
    if (step.conclusion === "skipped") continue;
    const failed = step.conclusion === "failure" || step.conclusion === "timed_out";
    if (!failed && step.conclusion !== "success") return [];
    if (
      (position === 0 && step.name === "Set up job") ||
      (position === timeline.length - 1 && step.name === "Complete job")
    ) {
      if (failed) return [];
      continue;
    }

    const logged = steps[index++];
    const start = Date.parse(step.started_at ?? "");
    const end = Date.parse(step.completed_at ?? "");
    const isPost = step.name.startsWith("Post ");
    if (
      logged === undefined ||
      !(start <= logged.time && logged.time <= end) ||
      (isPost ? logged.header !== postCleanup : !logged.header.startsWith(runGroup)) ||
      (step.name.startsWith("Run ") && logged.header !== `##[group]${step.name}`)
    )
      return [];
    if (failed) failing.push(logged);
  }
  return index === steps.length ? failing : [];
}

function resultFor(
  classification: FailureClass,
  complete: boolean,
  ids: Iterable<string>,
  tests: Iterable<string>,
): FailureResult {
  const signatureIds = [...ids].sort();
  const testIds = [...tests].sort();
  const reason = complete ? `${signatureIds.length} matching signatures` : "incomplete sample";
  return {
    classification,
    complete,
    signatures: signatureIds,
    testIds,
    summary: `CI failure: ${classification} (${reason}, ${testIds.length} test IDs).`,
  };
}

export function parseSignatures(input: unknown): FailureSignature[] {
  if (!Array.isArray(input)) throw new Error("Provide a JSON array of CI recovery signatures.");
  const ids = new Set(signatures.map(({ id }) => id));
  return input.map((record: unknown) => {
    if (
      typeof record !== "object" ||
      record === null ||
      !("id" in record && "classification" in record && "pattern" in record)
    ) {
      throw new Error("Provide id, classification and pattern for each CI recovery signature.");
    }
    const { id, classification, pattern } = record;
    const failureClass = precedence.find((candidate) => candidate === classification);
    if (
      typeof id !== "string" ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(id) ||
      ids.has(id) ||
      failureClass === undefined ||
      typeof pattern !== "string" ||
      pattern.trim() === ""
    ) {
      throw new Error(
        "Use a unique kebab-case signature ID, a supported classification and a nonempty pattern.",
      );
    }
    ids.add(id);
    return { id, classification: failureClass, pattern: new RegExp(pattern, "u") };
  });
}

class PytestRerunReport {
  #inReport = false;
  #allPassed = false;
  #testId: string | undefined;
  #nativeTraceback = false;
  #pendingAssertion = false;

  get hasUnconfirmedAssertion(): boolean {
    return this.#pendingAssertion;
  }

  confirmsNativeAssertion(output: string, lines: readonly string[], index: number): boolean {
    if (!this.#nativeTraceback || !nativePythonAssertion.test(output)) return false;
    const frame = stripVTControlCharacters(lines[index - 1] ?? "");
    if (!frame.startsWith("    ") && !frame.startsWith('  File "')) return false;

    // Native tracebacks can print an assertion explanation before the per-test result.
    const next = stripVTControlCharacters(lines[index + 1] ?? "");
    const result = next.startsWith("assert ")
      ? stripVTControlCharacters(lines[index + 2] ?? "")
      : next;
    return result === `PASSED ${this.#testId}`;
  }

  vetoesAssertion(output: string, lines: readonly string[], index: number): boolean {
    if (output.startsWith("=") && pytestRerunHeading.test(output)) {
      if (this.#pendingAssertion) return true;
      this.#inReport = true;
      this.#testId = undefined;
      this.#nativeTraceback = false;
      const previous = stripVTControlCharacters(lines[index - 1] ?? "");
      const progress = pytestPassesHeading.test(previous)
        ? stripVTControlCharacters(lines[index - 2] ?? "")
        : previous;
      this.#allPassed = pytestPassingProgress.exec(progress)?.[1]?.includes("R") === true;
      return false;
    }
    const assertion = pytestAssertion.test(output);
    if (!this.#inReport) return assertion;

    const testId =
      output.startsWith("RERUN ") && pytestRerun.test(output) ? output.slice(6) : undefined;
    if (testId !== undefined) {
      if (this.#pendingAssertion && testId !== this.#testId) return true;
      this.#testId = testId;
      this.#nativeTraceback = false;
    } else if (this.#testId !== undefined && output === `PASSED ${this.#testId}`) {
      this.#pendingAssertion = false;
      this.#testId = undefined;
      this.#nativeTraceback = false;
    } else if (this.#testId === undefined || pytestRerunBoundary.test(output)) {
      this.#inReport = false;
      this.#nativeTraceback = false;
      return this.#pendingAssertion || assertion;
    } else if (assertion) {
      this.#pendingAssertion = true;
    } else if (
      this.#allPassed &&
      pytestAssertionLocation.exec(output)?.[1] === this.#testId.split("::", 1)[0]
    ) {
      // Older plugins omit the per-test result. The preceding all-pass progress
      // proves the outcome, and the location line bounds the displayed assertion.
      this.#pendingAssertion = false;
      this.#testId = undefined;
      this.#nativeTraceback = false;
    } else if (output === "Traceback (most recent call last):") {
      const previous = stripVTControlCharacters(lines[index - 1] ?? "");
      this.#nativeTraceback ||= previous === `RERUN ${this.#testId}`;
    } else if (this.#nativeTraceback && !nativeTracebackLine.test(output)) {
      this.#nativeTraceback = false;
    }
    return false;
  }
}

function classifyStep(lines: readonly string[], table: readonly FailureSignature[]) {
  const matched = new Map<FailureClass, Set<string>>();
  const testIds = new Set<string>();
  const reruns = new PytestRerunReport();
  let sawTransient = false;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    const hadTransient = sawTransient;
    if (hadTransient) {
      const output = stripVTControlCharacters(line);
      // Keep raw-line vetoes that ANSI normalization could hide.
      if (
        ((functionalFailure.test(output) || (output !== line && functionalFailure.test(line))) &&
          !reruns.confirmsNativeAssertion(output, lines, index)) ||
        pytestFailure.test(output) ||
        reruns.vetoesAssertion(output, lines, index)
      ) {
        return { classification: "functional-defect" as const, ids: [], testIds };
      }
    }
    for (const { id, classification, pattern } of table) {
      const match = pattern.exec(line);
      if (match === null) continue;
      if (classification === "intermittent-test") {
        const testId = match.groups?.testId;
        if (testId === undefined || !stableTestId.test(testId)) continue;
        testIds.add(testId);
      }
      if (classification === "functional-defect" && hadTransient) {
        return { classification, ids: [id], testIds };
      }
      sawTransient ||= classification !== "functional-defect";
      const ids = matched.get(classification) ?? new Set<string>();
      ids.add(id);
      matched.set(classification, ids);
    }
  }
  if (reruns.hasUnconfirmedAssertion) {
    return { classification: "functional-defect" as const, ids: [], testIds };
  }
  const classification =
    precedence.find((candidate) => matched.has(candidate)) ?? "functional-defect";
  return { classification, ids: matched.get(classification) ?? [], testIds };
}

export function classifyFailure(
  sample: FailureSample,
  extraSignatures: readonly FailureSignature[] = [],
): FailureResult {
  if (
    !sample.complete ||
    sample.logs.length === 0 ||
    (sample.jobSteps !== undefined && sample.jobSteps.length !== sample.logs.length) ||
    sample.logs.some((log) => log === null || log.trim() === "")
  ) {
    return resultFor("functional-defect", false, [], []);
  }

  const table = [...signatures, ...extraSignatures].map(({ id, classification, pattern }) => ({
    id,
    classification,
    pattern: new RegExp(pattern.source, pattern.flags.replaceAll(/[gy]/gu, "")),
  }));
  const matched = new Map<FailureClass, Set<string>>();
  const testIds = new Set<string>();
  let undelimited = false;
  for (const [index, log] of sample.logs.entries()) {
    const timeline = sample.jobSteps?.[index];
    if (sample.jobSteps !== undefined && !Array.isArray(timeline)) {
      return resultFor("functional-defect", false, [], []);
    }
    const steps = failedLogSteps(log ?? "", timeline);
    undelimited ||= steps.length === 0;
    for (const { output } of steps) {
      const step = classifyStep(output, table);
      const ids = matched.get(step.classification) ?? new Set<string>();
      for (const id of step.ids) ids.add(id);
      matched.set(step.classification, ids);
      if (step.classification === "intermittent-test") {
        for (const id of step.testIds) testIds.add(id);
      }
    }
  }
  const classification =
    undelimited || matched.has("functional-defect")
      ? "functional-defect"
      : (precedence.find((candidate) => matched.has(candidate)) ?? "functional-defect");
  return resultFor(
    classification,
    true,
    matched.get(classification) ?? [],
    classification === "intermittent-test" ? testIds : [],
  );
}
