import type { ForceNode } from "../src/force-gpu/state";

// Test oracle only. Never imported by the production simulation.
export function referenceStep(input: readonly ForceNode[], alpha: number, controls: {
  alphaDecay?: number; alphaTarget?: number; retention?: number;
  targetX?: number; targetY?: number; strengthX?: number; strengthY?: number;
} = {}): { nodes: ForceNode[]; alpha: number } {
  alpha += ((controls.alphaTarget ?? 0) - alpha) * (controls.alphaDecay ?? Math.fround(1 - 0.001 ** (1 / 300)));
  return { alpha, nodes: input.map((n) => {
    let vx = ((n.vx ?? 0) + ((controls.targetX ?? 0) - n.x) * (controls.strengthX ?? 0.1) * alpha) * (controls.retention ?? 0.6);
    let vy = ((n.vy ?? 0) + ((controls.targetY ?? 0) - n.y) * (controls.strengthY ?? 0.1) * alpha) * (controls.retention ?? 0.6);
    let x = n.x + vx, y = n.y + vy;
    if (n.fx !== undefined) { x = n.fx; vx = 0; }
    if (n.fy !== undefined) { y = n.fy; vy = 0; }
    return { ...n, x, y, vx, vy };
  }) };
}

export function pairJitter(i: number, j: number, axis: number, seed = 0) {
  const h = ((Math.min(i, j) + 1) * 1664525 + (Math.max(i, j) + 1) * 1013904223 + seed + axis * 374761393) >>> 0;
  return (((h & 65535) + 0.5) / 65536 - 0.5) * 1e-6 * (i < j ? 1 : -1);
}

export function referenceRepulsion(nodes: readonly ForceNode[], alpha: number, options: {
  distanceMin?: number; distanceMax?: number; seed?: number;
} = {}) {
  const min = options.distanceMin ?? 1, max = options.distanceMax ?? 10000;
  return nodes.map((node, i) => {
    let vx = 0, vy = 0;
    nodes.forEach((other, j) => {
      if (i === j) return;
      let dx = other.x - node.x, dy = other.y - node.y;
      if (dx * dx + dy * dy >= max * max) return;
      if (dx === 0) dx = pairJitter(i, j, 0, options.seed);
      if (dy === 0) dy = pairJitter(i, j, 1, options.seed);
      const d2 = dx * dx + dy * dy;
      const strength = (other.charge ?? -30) * alpha / Math.max(d2, min * Math.sqrt(d2));
      vx += dx * strength; vy += dy * strength;
    });
    return { x: vx, y: vy };
  });
}
