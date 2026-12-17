import { loadEvidenceConfig } from "./config.ts";
export { loadEvidenceConfig } from "./config.ts";
import { makeStore } from "./store.ts";
import type { EvidenceStore, StoreConfig } from "./types.ts";

export type * from "./types.ts";

export function createEvidenceStore(config: StoreConfig = {}): EvidenceStore {
  return makeStore(loadEvidenceConfig(config));
}
