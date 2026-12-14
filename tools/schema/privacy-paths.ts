import { checkPrivacyFiles } from "../privacy.ts";

export function checkTrackedPaths(paths: string[], terms: string[]): string[] {
  const errors: string[] = [];
  for (const pathname of paths) {
    const segments = pathname.split("/");
    const findings = segments.map((segment) =>
      checkPrivacyFiles([{ pathname: "tracked-path", contents: Buffer.from(segment) }], terms),
    );
    const safePath = segments
      .map((segment, index) => ((findings[index]?.length ?? 0) > 0 ? "<redacted>" : segment))
      .join("/");
    for (const finding of findings.flat()) {
      const label = /swarmready-check\(privacy\): ([^.]+)\./u.exec(finding)?.[1] ?? "private data";
      errors.push(
        `tracked path ${JSON.stringify(safePath)}: swarmready-check(privacy): ${label} in filename. Rename the affected tracked path to an anonymized name.`,
      );
    }
  }
  return errors;
}
