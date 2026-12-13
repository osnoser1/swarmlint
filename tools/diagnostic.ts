export function diagnostic(
  location: { pathname: string; line: number },
  check: "schema" | "privacy",
  problem: string,
  fix: string,
): string {
  return `${location.pathname}:${location.line}: swarmready-check(${check}): ${problem}. ${fix}`;
}
