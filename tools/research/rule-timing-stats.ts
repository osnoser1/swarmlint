import { isDeepStrictEqual } from "node:util";

interface Scope {
  rules: number;
  diagnostics: number;
}

interface Sample {
  ms: number;
  scope: Scope;
}

export async function timePairs(
  pairs: number,
  disabled: boolean,
  sample: (side: "control" | "toggled") => Promise<Sample>,
): Promise<{
  control: Scope & { medianMs: number };
  toggled: Scope & { medianMs: number };
  medianDelta: number;
  range: [number, number];
}> {
  const control = (await sample("control")).scope;
  const toggled = (await sample("toggled")).scope;
  if (toggled.rules - control.rules !== (disabled ? -1 : 1)) {
    throw new Error(
      "The active rule count did not change by one. Check the plugin and whether the rule requires options.typeAware in the control config.",
    );
  }
  const controlTimes: number[] = [];
  const toggledTimes: number[] = [];
  const deltas: number[] = [];
  for (let pair = 0; pair < pairs; pair++) {
    const toggleFirst = pair % 2 === 0;
    const first = await sample(toggleFirst ? "toggled" : "control");
    const second = await sample(toggleFirst ? "control" : "toggled");
    const [a, b] = toggleFirst ? [second, first] : [first, second];
    if (!isDeepStrictEqual(a.scope, control) || !isDeepStrictEqual(b.scope, toggled)) {
      throw new Error(
        "Lint scope or diagnostic counts changed between runs. Retry with stable inputs.",
      );
    }
    controlTimes.push(a.ms);
    toggledTimes.push(b.ms);
    deltas.push(b.ms - a.ms);
  }
  deltas.sort((a, b) => a - b);
  return {
    control: { ...control, medianMs: median(controlTimes) },
    toggled: { ...toggled, medianMs: median(toggledTimes) },
    medianDelta: median(deltas),
    range: [round(deltas[0] ?? 0), round(deltas.at(-1) ?? 0)],
  };
}

function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle] ?? 0;
  return round(sorted.length % 2 === 0 ? (upper + (sorted[middle - 1] ?? 0)) / 2 : upper);
}

function round(ms: number): number {
  return Number(ms.toFixed(3));
}
