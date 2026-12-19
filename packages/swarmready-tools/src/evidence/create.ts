import { loadEvidenceConfigResult } from "./config.ts";
import { makeStore } from "./store.ts";
import type { EvidenceStore, StoreConfig } from "./types.ts";

export function createEvidenceStore(config: StoreConfig = {}): EvidenceStore {
  const loaded = loadEvidenceConfigResult(config);
  return makeStore(loaded.config, {}, loaded.rootFromConfig);
}
