import { cp, rm } from "node:fs/promises";

const pkg = new URL("../packages/swarmready/", import.meta.url);
const dist = new URL("dist/", pkg);

if (process.argv[2] === "--clean") {
  await rm(dist, { recursive: true, force: true });
} else {
  await cp(new URL("src/policy/", pkg), new URL("policy/", dist), { recursive: true });
  await cp(new URL("../LICENSE", import.meta.url), new URL("LICENSE", pkg));
}
