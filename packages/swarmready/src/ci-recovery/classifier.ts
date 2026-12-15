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

const logPrefix = /^(?:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z )?(?:##\[error\])?/u;
const stableTestId = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/u;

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

export function classifyFailure(
  sample: FailureSample,
  extraSignatures: readonly FailureSignature[] = [],
): FailureResult {
  if (
    !sample.complete ||
    sample.logs.length === 0 ||
    sample.logs.some((log) => log === null || log.trim() === "")
  ) {
    return resultFor("functional-defect", false, [], []);
  }

  const matched = new Map<FailureClass, Set<string>>();
  const testIds = new Set<string>();
  const table = [...signatures, ...extraSignatures].map(({ id, classification, pattern }) => ({
    id,
    classification,
    pattern: new RegExp(pattern.source, pattern.flags.replaceAll(/[gy]/gu, "")),
  }));
  for (const log of sample.logs) {
    for (const raw of (log ?? "").split(/\r?\n/u)) {
      const line = raw.replace(logPrefix, "");
      for (const { id, classification, pattern } of table) {
        const match = pattern.exec(line);
        if (match === null) continue;
        if (classification === "intermittent-test") {
          const testId = match.groups?.testId;
          if (testId === undefined || !stableTestId.test(testId)) continue;
          testIds.add(testId);
        }
        const ids = matched.get(classification) ?? new Set<string>();
        ids.add(id);
        matched.set(classification, ids);
      }
    }
  }

  const classification =
    precedence.find((candidate) => matched.has(candidate)) ?? "functional-defect";
  return resultFor(
    classification,
    true,
    matched.get(classification) ?? [],
    classification === "intermittent-test" ? testIds : [],
  );
}
