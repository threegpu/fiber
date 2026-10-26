import type { ForceLink, ForceNode } from "../src/force-gpu/state";

/** G8's frozen comparative screen. This is not an absolute usefulness floor. */
export function qualityInput(topology: "dense32" | "chain1024", seed: number) {
  if (!Number.isInteger(seed) || seed < 0 || seed > 19) throw new RangeError("Quality seed must be0..19");
  if (topology !== "dense32" && topology !== "chain1024") throw new RangeError("Unknown frozen topology");
  const count = topology === "dense32" ? 32 : 1024;
  let s = seed;
  const random = () => { s = (Math.imul(1664525, s) + 1013904223) >>> 0; return (s / 2 ** 32 - 0.5) * 200; };
  const nodes: ForceNode[] = Array.from({ length: count }, (_, i) => ({
    x: Math.fround(seed === 0 ? i % 32 * 3 : random()),
    y: Math.fround(seed === 0 ? Math.floor(i / 32) * 3 + i * 0.001 : random()), vx: 0, vy: 0,
  }));
  const links: ForceLink[] = [];
  for (let i = 0; i < count; i++) {
    if (topology === "dense32") for (let j = 1; j <= 8; j++) links.push({ source: i, target: (i + j) % count });
    else if (i > 0) links.push({ source: i - 1, target: i });
  }
  return { nodes, links };
}

export function positiveF32Step(value: number) {
  if (!Number.isFinite(value) || Math.fround(value) !== value) throw new RangeError("Expected a finite f32 input");
  const f32 = new Float32Array([value]), bits = new Uint32Array(f32.buffer);
  if (value === 0) bits[0] = 1;
  else bits[0] += value > 0 ? 1 : -1;
  if (!Number.isFinite(f32[0])) throw new RangeError("f32 increment overflow");
  return f32[0];
}

export function sensitivityInput(nodes: readonly ForceNode[]) {
  return nodes.map((node) => ({ ...node, x: positiveF32Step(node.x) }));
}

export function assertQualityNodes(nodes: readonly ForceNode[]) {
  if (!nodes.length) throw new Error("Missing quality nodes");
  for (const n of nodes) {
    if (![n.x, n.y, n.vx ?? 0, n.vy ?? 0].every(Number.isFinite)
      || Math.abs(n.x) > 10000 || Math.abs(n.y) > 10000) throw new Error("Quality snapshot is nonfinite or outside10000");
  }
}

export function qualityMetrics(nodes: readonly ForceNode[], links: readonly ForceLink[]) {
  assertQualityNodes(nodes);
  if (!links.length) throw new Error("Missing quality links");
  let squared = 0, speed = 0, overlaps = 0;
  for (const link of links) {
    const a = nodes[link.source], b = nodes[link.target];
    squared += (Math.hypot(a.x - b.x, a.y - b.y) - (link.distance ?? 30)) ** 2;
  }
  for (let i = 0; i < nodes.length; i++) {
    speed += (nodes[i].vx ?? 0) ** 2 + (nodes[i].vy ?? 0) ** 2;
    for (let j = i + 1; j < nodes.length; j++) {
      if ((nodes[i].x - nodes[j].x) ** 2 + (nodes[i].y - nodes[j].y) ** 2 < 36) overlaps++;
    }
  }
  return { linkRmsError: Math.sqrt(squared / links.length), speedRms: Math.sqrt(speed / nodes.length), overlaps };
}
export type QualityMetrics = ReturnType<typeof qualityMetrics>;

export function compareQuality(gpu: QualityMetrics, cpu: QualityMetrics) {
  if (![...Object.values(gpu), ...Object.values(cpu)].every((v) => Number.isFinite(v) && v >= 0)) throw new Error("Invalid quality metrics");
  const checks = {
    linkRmsError: gpu.linkRmsError <= cpu.linkRmsError + Math.max(0.1, 0.01 * cpu.linkRmsError),
    speedRms: gpu.speedRms <= cpu.speedRms + Math.max(0.01, 0.05 * cpu.speedRms),
    overlaps: gpu.overlaps <= cpu.overlaps + Math.max(2, 0.05 * cpu.overlaps),
  };
  return { ...checks, pass: Object.values(checks).every(Boolean) };
}
