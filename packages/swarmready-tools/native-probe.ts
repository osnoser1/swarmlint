import {
  atomicWrite,
  hostId,
  runId,
  gitContext,
  withMaintenanceLock,
  sweepReceipts,
  writeReceipt,
  readReceipt,
  fingerprint,
} from "./src/shared/index.ts";

const root = process.argv[2];
if (root === undefined) throw new Error("Pass an empty temporary directory.");
const id = hostId(root);
atomicWrite(root + "/status.json", "{}");
if (id !== hostId(root) || runId(id).length !== 62 || gitContext(".").head.length === 0)
  throw new Error("Check native host identity and Git metadata.");
await withMaintenanceLock(
  root + "/lock",
  () => {
    const hash = fingerprint("request");
    writeReceipt(root, "key", { fingerprint: hash, data: "ok" });
    if (readReceipt(root, "key", hash)?.data !== "ok" || sweepReceipts(root) !== 0)
      throw new Error("Check native receipt persistence.");
  },
  { backend: "sqlite" },
);
