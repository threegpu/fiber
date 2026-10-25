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
