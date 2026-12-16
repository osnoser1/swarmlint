import { createEvidenceStore } from "./src/evidence/index.ts";
const root = process.argv[2];
if (root === undefined) throw new Error("Pass a temporary root.");
const store = createEvidenceStore({
  root,
  policy: {
    inspectPath() {
      throw new Error("Coverage probe refuses inputs.");
    },
    inspector() {
      return { update() {}, finish() {} };
    },
  },
});
await store.putFiles({ producer: "probe" }, ["a"]);
