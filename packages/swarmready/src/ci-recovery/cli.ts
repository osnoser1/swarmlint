#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";

import { classifyFailure, parseSignatures } from "./classifier.ts";

const usage = "Usage: swarmready-ci-classify [--complete] [--signatures FILE.json] JOB.log ...";

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      complete: { type: "boolean" },
      help: { type: "boolean" },
      signatures: { type: "string" },
    },
  });
  if (values.help === true) {
    console.log(usage);
    return;
  }
  const additional =
    values.signatures !== undefined
      ? parseSignatures(JSON.parse(await readFile(values.signatures, "utf8")) as unknown)
      : [];
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const logs = await Promise.all(
    positionals.map((file) =>
      readFile(file)
        .then((bytes) => decoder.decode(bytes))
        .catch(() => null),
    ),
  );
  const result = classifyFailure({ complete: values.complete ?? false, logs }, additional);
  console.log(JSON.stringify(result));
  console.error(result.summary);
}

await main().catch((error: unknown) => {
  console.error(`${String(error).replaceAll(/\s+/gu, " ")}. ${usage}`);
  process.exitCode = 1;
});
