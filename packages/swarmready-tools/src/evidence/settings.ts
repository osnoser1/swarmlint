import type { StoreConfig } from "./types.ts";

export function settings(config: StoreConfig, key: string): StoreConfig {
  const local = config.repos?.[key];
  if (!local) return config;
  return {
    ...config,
    quotas: Object.assign({}, config.quotas, local.quotas),
    retention: Object.assign({}, config.retention, local.retention),
    ...(local.changeRequestResolver
      ? {
          changeRequestResolver: Object.assign(
            {},
            typeof config.changeRequestResolver === "object" ? config.changeRequestResolver : {},
            local.changeRequestResolver,
          ),
        }
      : {}),
  };
}

const GB = 1e9;
const round = (n: number) => Math.round(n / GB) * GB;

export function high(
  config: StoreConfig,
  total: number,
  free: number,
  physical: number,
): { hostHigh: number; repoHigh: number } {
  const q = config.quotas ?? {};
  const hostHigh =
    q.hostHighBytes ??
    Math.min(
      Math.max(4 * GB, round(total * 0.015)),
      25 * GB,
      Math.max(4 * GB, round((free + physical) * 0.25)),
    );
  const repoHigh = q.repoHighBytes ?? Math.min(10 * GB, Math.max(2 * GB, round(hostHigh * 0.4)));
  return { hostHigh, repoHigh };
}
