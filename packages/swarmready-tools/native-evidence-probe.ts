import { createEvidenceStore } from "./src/evidence/index.ts";
const root = process.argv[2];
if (root === undefined) throw new Error("Pass a temporary root.");
const store = createEvidenceStore({
  root,
  policy: {
    inspectPath() {
      return { ok: false, version: 1, file: "a", ruleId: "probe", alternative: "Remove a." };
    },
    inspector() {
      return { update() {}, finish() {} };
    },
  },
});
await store.openRepo("probe/probe").putFiles({ producer: "probe" }, ["a"]);
