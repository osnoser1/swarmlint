export function diagnostic(
  location: { pathname: string; line: number },
  check: "schema" | "privacy" | "presets",
  problem: string,
  fix: string,
): string {
  return `${location.pathname}:${location.line}: swarmready-check(${check}): ${problem}. ${fix}`;
}

interface Report {
  check: string;
  problem: string;
  next: string;
  details?: string[];
}

export function reportFailure({ check, problem, next, details = [] }: Report, json = false): void {
  if (json) {
    console.log(JSON.stringify({ check, severity: "error", problem, next, details }));
  } else {
    for (const detail of details) console.error(detail);
    console.error(`swarmready-check(${check}): ${singleLine(problem)}`);
    console.error(`Next: ${next}`);
  }
  process.exitCode = 1;
}

export function singleLine(message: string): string {
  return message.replaceAll("\r", "\\r").replaceAll("\n", "\\n");
}
