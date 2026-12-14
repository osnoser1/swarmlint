import { checkPrivacyFiles } from "../privacy.ts";

export function checkTrackedPaths(paths: string[], terms: string[]): string[] {
  const errors: string[] = [];
  for (const pathname of paths) {
    const fullFindings = checkPrivacyFiles(
      [{ pathname: "tracked-path", contents: Buffer.from(`/${pathname}`) }],
      terms,
    );
    const segments = pathname.split("/");
    const findings = segments.map((segment) =>
      checkPrivacyFiles([{ pathname: "tracked-path", contents: Buffer.from(segment) }], terms),
    );
    const safePath =
      fullFindings.length > 0
        ? "<redacted>"
        : segments
            .map((segment, index) => ((findings[index]?.length ?? 0) > 0 ? "<redacted>" : segment))
            .join("/");
    const labels = new Set<string>();
    for (const finding of [...fullFindings, ...findings.flat()]) {
      const label = /swarmready-check\(privacy\): ([^.]+)\./u.exec(finding)?.[1] ?? "private data";
      if (labels.has(label)) continue;
      labels.add(label);
      errors.push(
        `tracked path ${JSON.stringify(safePath)}: swarmready-check(privacy): ${label} in filename. Rename the affected tracked path to an anonymized name.`,
      );
    }
  }
  return errors;
}
