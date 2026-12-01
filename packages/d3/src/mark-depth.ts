import type { GpuElement } from "./gpu-document";

export type MarkDepth = { z: number; depth: number; z1: number; z2: number };

const ZERO_DEPTH: Readonly<MarkDepth> = Object.freeze({ z: 0, depth: 0, z1: 0, z2: 0 });

function parseLength(value: string | null): number {
  if (value === null) return 0;
  const trimmed = value.trim();
  const parsed = Number(trimmed.endsWith("px") ? trimmed.slice(0, -2) : trimmed);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Read local depth attributes without adding GPU instance channels. */
export function readMarkDepth(element: GpuElement): MarkDepth {
  switch (element.tagName) {
    case "rect": {
      const depthAttr = element.getAttribute("depth");
      const zAttr = element.getAttribute("z");
      if (depthAttr === null && zAttr === null) return ZERO_DEPTH;
      return { z: parseLength(zAttr), depth: Math.max(0, parseLength(depthAttr)), z1: 0, z2: 0 };
    }
    case "circle":
    case "ellipse":
    case "text": {
      const zAttr = element.getAttribute("z");
      if (zAttr === null) return ZERO_DEPTH;
      return { z: parseLength(zAttr), depth: 0, z1: 0, z2: 0 };
    }
    case "line": {
      const z1Attr = element.getAttribute("z1");
      const z2Attr = element.getAttribute("z2");
      if (z1Attr === null && z2Attr === null) return ZERO_DEPTH;
      return { z: 0, depth: 0, z1: parseLength(z1Attr), z2: parseLength(z2Attr) };
    }
    default:
      return ZERO_DEPTH;
  }
}
