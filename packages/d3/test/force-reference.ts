import type { ForceNode, ForceLink } from "../src/force-gpu/state";

// Test oracle only. Never imported by the production simulation.
export interface ReferenceControls {
  alphaDecay?: number; alphaTarget?: number; retention?: number;
  targetX?: number; targetY?: number; strengthX?: number; strengthY?: number; targetZ?: number; strengthZ?: number;
}
export function referenceStep(input: readonly ForceNode[], alpha: number, controls: ReferenceControls = {}): { nodes: ForceNode[]; alpha: number } {
  alpha += ((controls.alphaTarget ?? 0) - alpha) * (controls.alphaDecay ?? Math.fround(1 - 0.001 ** (1 / 300)));
  return { alpha, nodes: input.map((n) => {
    let vx = ((n.vx ?? 0) + ((controls.targetX ?? 0) - n.x) * (controls.strengthX ?? 0.1) * alpha) * (controls.retention ?? 0.6);
    let vy = ((n.vy ?? 0) + ((controls.targetY ?? 0) - n.y) * (controls.strengthY ?? 0.1) * alpha) * (controls.retention ?? 0.6);
    let x = n.x + vx, y = n.y + vy;
    if (n.fx !== undefined) { x = n.fx; vx = 0; }
    if (n.fy !== undefined) { y = n.fy; vy = 0; }
    if (n.z === undefined) return { ...n, x, y, vx, vy };
    let vz = ((n.vz ?? 0) + ((controls.targetZ ?? 0) - n.z) * (controls.strengthZ ?? 0.1) * alpha) * (controls.retention ?? 0.6);
    let z = n.z + vz;
    if (n.fz !== undefined) { z = n.fz; vz = 0; }
    return { ...n, x, y, z, vx, vy, vz };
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
  // 3D when the nodes carry z: the same law in xyz, with jitter axis 2 for a zero z delta.
  const deep = nodes.some((n) => n.z !== undefined);
  return nodes.map((node, i) => {
    let vx = 0, vy = 0, vz = 0;
    nodes.forEach((other, j) => {
      if (i === j) return;
      let dx = other.x - node.x, dy = other.y - node.y, dz = deep ? (other.z ?? 0) - (node.z ?? 0) : 0;
      if (dx * dx + dy * dy + dz * dz >= max * max) return;
      if (dx === 0) dx = pairJitter(i, j, 0, options.seed);
      if (dy === 0) dy = pairJitter(i, j, 1, options.seed);
      if (deep && dz === 0) dz = pairJitter(i, j, 2, options.seed);
      const d2 = dx * dx + dy * dy + dz * dz;
      const strength = (other.charge ?? -30) * alpha / Math.max(d2, min * Math.sqrt(d2));
      vx += dx * strength; vy += dy * strength; vz += dz * strength;
    });
    return deep ? { x: vx, y: vy, z: vz } : { x: vx, y: vy };
  });
}

export function referenceLinks(nodes: readonly ForceNode[], links: readonly ForceLink[], alpha: number, seed = 0) {
  const deep = nodes.some((n) => n.z !== undefined);
  const degree = nodes.map(() => 0), delta = nodes.map(() => ({ x: 0, y: 0, z: 0 }));
  links.forEach(({ source, target }) => { degree[source]++; degree[target]++; });
  for (const link of links) {
    const a = nodes[link.source], b = nodes[link.target];
    const dx = b.x + (b.vx ?? 0) - a.x - (a.vx ?? 0) || pairJitter(link.source, link.target, 0, seed);
    const dy = b.y + (b.vy ?? 0) - a.y - (a.vy ?? 0) || pairJitter(link.source, link.target, 1, seed);
    const dz = deep ? (b.z ?? 0) + (b.vz ?? 0) - (a.z ?? 0) - (a.vz ?? 0) || pairJitter(link.source, link.target, 2, seed) : 0;
    const length = deep ? Math.hypot(dx, dy, dz) : Math.hypot(dx, dy);
    const strength = Math.fround(link.strength ?? 1 / Math.min(degree[link.source], degree[link.target]));
    const bias = Math.fround(degree[link.source] / (degree[link.source] + degree[link.target]));
    const k = (length - Math.fround(link.distance ?? 30)) / length * alpha * strength;
    delta[link.source].x += dx * k * (1 - bias); delta[link.source].y += dy * k * (1 - bias);
    delta[link.target].x -= dx * k * bias; delta[link.target].y -= dy * k * bias;
    delta[link.source].z += dz * k * (1 - bias); delta[link.target].z -= dz * k * bias;
  }
  return deep ? delta : delta.map(({ x, y }) => ({ x, y }));
}

/** One full tick in 2D or 3D: cool, then links and charge from the same pre-integration state, then integrate. */
export function referenceTick(input: readonly ForceNode[], links: readonly ForceLink[], alpha: number, controls: ReferenceControls = {},
  options: { distanceMin?: number; distanceMax?: number; seed?: number } = {}) {
  const cooled = alpha + ((controls.alphaTarget ?? 0) - alpha) * (controls.alphaDecay ?? Math.fround(1 - 0.001 ** (1 / 300)));
  const charge = referenceRepulsion(input, cooled, options), pull = referenceLinks(input, links, cooled, options.seed);
  const pushed = input.map((n, i) => {
    const c = charge[i] as { x: number; y: number; z?: number }, l = pull[i] as { x: number; y: number; z?: number };
    const f = { x: c.x + l.x, y: c.y + l.y, z: (c.z ?? 0) + (l.z ?? 0) };
    return n.z === undefined ? { ...n, vx: (n.vx ?? 0) + f.x, vy: (n.vy ?? 0) + f.y }
      : { ...n, vx: (n.vx ?? 0) + f.x, vy: (n.vy ?? 0) + f.y, vz: (n.vz ?? 0) + f.z };
  });
  return referenceStep(pushed, alpha, controls);
}

// Diagnostic oracle: round each shader operation and each stored result to f32.
export function referenceLinksF32(nodes: readonly ForceNode[], links: readonly ForceLink[], alpha: number, seed = 0) {
  const f = Math.fround, degree = nodes.map(() => 0), delta = nodes.map(() => ({ x: 0, y: 0 }));
  links.forEach(({ source, target }) => { degree[source]++; degree[target]++; });
  for (const link of links) {
    const a = nodes[link.source], b = nodes[link.target];
    const dx = f(f(b.x + (b.vx ?? 0)) - f(a.x + (a.vx ?? 0))) || f(pairJitter(link.source, link.target, 0, seed));
    const dy = f(f(b.y + (b.vy ?? 0)) - f(a.y + (a.vy ?? 0))) || f(pairJitter(link.source, link.target, 1, seed));
    const length = f(Math.sqrt(f(f(dx * dx) + f(dy * dy))));
    const bias = f(degree[link.source] / (degree[link.source] + degree[link.target]));
    const strength = f(link.strength ?? 1 / Math.min(degree[link.source], degree[link.target]));
    const correction = f(f(f(f(length - f(link.distance ?? 30)) / length) * f(alpha)) * strength);
    const source = f(correction * f(1 - bias)), target = f(correction * bias);
    delta[link.source].x = f(delta[link.source].x + f(dx * source));
    delta[link.source].y = f(delta[link.source].y + f(dy * source));
    delta[link.target].x = f(delta[link.target].x + f(-dx * target));
    delta[link.target].y = f(delta[link.target].y + f(-dy * target));
  }
  return delta;
}
