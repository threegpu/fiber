import type { ScatterDatum } from "../lib/d3-examples/scatterplot";

export type ScatterSettings = {
  count: number;
  relationship: "inverse" | "direct";
  labels: boolean;
};
export const DEFAULT_SCATTER_SETTINGS: ScatterSettings = {
  count: 96,
  relationship: "inverse",
  labels: false,
};

/** Synthetic car-like data. Repeatable so controls and source examples agree. */
export function scatterData(settings: ScatterSettings): ScatterDatum[] {
  let seed = 42;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  return Array.from({ length: settings.count }, (_, index) => {
    const mpg = 10 + random() * 34;
    const noise = (random() + random() - 1) * 58;
    const trend =
      settings.relationship === "inverse" ? 280 - mpg * 5 : 35 + mpg * 5;
    return {
      mpg,
      hp: Math.max(30, trend + noise),
      name: settings.labels ? `Car ${index + 1}` : "",
    };
  });
}
