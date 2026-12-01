import type { GpuElement } from "./gpu-document";

export type MarkDepth = { z: number; depth: number; z1: number; z2: number };

/** Read local depth attributes without adding GPU instance channels. */
export function readMarkDepth(element: GpuElement): MarkDepth {
  const result: MarkDepth = { z: 0, depth: 0, z1: 0, z2: 0 };
  const length = (name: string): number => {
    const value = element.getAttribute(name);
    const parsed = Number(value?.trim().replace(/px$/, "") ?? 0);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  switch (element.tagName) {
    case "rect":
      result.depth = Math.max(0, length("depth"));
      result.z = length("z");
      break;
    case "circle":
    case "ellipse":
    case "text":
      result.z = length("z");
      break;
    case "line":
      result.z1 = length("z1");
      result.z2 = length("z2");
      break;
  }
  return result;
}
