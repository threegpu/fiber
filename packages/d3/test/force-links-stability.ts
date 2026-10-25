import type { WebGPURenderer } from "three/webgpu";
import { createForceState, type ForceNode, type ForceLink } from "../src/force-gpu/state";
import { createForceIntegrator } from "../src/force-gpu/integrator";
import { createLinkForce } from "../src/force-gpu/links";
import { referenceLinks } from "./force-reference";

function quality(nodes: readonly ForceNode[], links: readonly ForceLink[]) {
  let squared = 0, speed = 0, overlaps = 0;
  for (const link of links) {
    const a = nodes[link.source], b = nodes[link.target];
    squared += (Math.hypot(a.x - b.x, a.y - b.y) - (link.distance ?? 30)) ** 2;
  }
  for (let i = 0; i < nodes.length; i++) {
    speed += (nodes[i].vx ?? 0) ** 2 + (nodes[i].vy ?? 0) ** 2;
    for (let j = i + 1; j < nodes.length; j++) if ((nodes[i].x - nodes[j].x) ** 2 + (nodes[i].y - nodes[j].y) ** 2 < 36) overlaps++;
  }
  return { linkRmsError: Math.sqrt(squared / links.length), speedRms: Math.sqrt(speed / nodes.length), overlaps };
}

/** G5a proposal diagnostic only. It cannot close G5 or replace the old gate. */
export async function observeLinkStability(renderer: WebGPURenderer) {
  const rows = [], decay = Math.fround(1 - 0.001 ** (1 / 300));
  for (const count of [32, 256, 1024]) for (const topology of ["chain", "star", "clustered", "dense"]) {
    let cpu: ForceNode[] = Array.from({ length: count }, (_, i) => ({ x: Math.fround(i % 32 * 3),
      y: Math.fround(Math.floor(i / 32) * 3 + i * 0.001), vx: 0, vy: 0 }));
    const links: ForceLink[] = [];
    if (topology === "chain") for (let i = 1; i < count; i++) links.push({ source: i - 1, target: i });
    if (topology === "star") for (let i = 1; i < count; i++) links.push({ source: 0, target: i });
    if (topology === "clustered") {
      for (let i = 1; i < count; i++) links.push({ source: i % 8 ? i - i % 8 : i - 8, target: i });
    }
    if (topology === "dense") for (let i = 0; i < count; i++) for (let j = 1; j <= 8; j++) links.push({ source: i, target: (i + j) % count });
    const state = createForceState(renderer, { nodes: cpu, links });
    const pass = createLinkForce(state), integrator = createForceIntegrator(state, { alphaDecay: decay,
      retention: 0.6, strengthX: 0, strengthY: 0 }, [pass]);
    let alpha = 1, gpu: ForceNode[] = [], maxCoordinateError = 0, coordinateFailures = 0;
    const snapshots = [];
    try {
      for (let step = 1; step <= 300; step++) {
        alpha += (0 - alpha) * decay;
        const delta = referenceLinks(cpu, links, alpha);
        cpu = cpu.map((n, i) => {
          const vx = ((n.vx ?? 0) + delta[i].x) * 0.6, vy = ((n.vy ?? 0) + delta[i].y) * 0.6;
          return { x: n.x + vx, y: n.y + vy, vx, vy };
        });
        integrator.step();
        if (step === 1 || step === 100 || step === 300) {
          const actual = new Float32Array(await renderer.getArrayBufferAsync(state.buffers.nodes));
          gpu = cpu.map((_, i) => ({ x: actual[i * 4], y: actual[i * 4 + 1], vx: actual[i * 4 + 2], vy: actual[i * 4 + 3] }));
          for (let i = 0; i < count; i++) for (const key of ["x", "y", "vx", "vy"] as const) {
            const value = gpu[i][key]!, expected = cpu[i][key]!, error = Math.abs(value - expected);
            if (!Number.isFinite(value) || !Number.isFinite(expected) || Math.abs(gpu[i].x) > 10000 || Math.abs(gpu[i].y) > 10000) throw new Error("link stability finite/bounds failure");
            maxCoordinateError = Math.max(maxCoordinateError, error);
            if (error > 0.001 + 0.0001 * Math.abs(expected)) coordinateFailures++;
          }
          snapshots.push({ step, gpu: [...actual], cpu: cpu.map((n) => [n.x, n.y, n.vx, n.vy]) });
        }
      }
      const actual = quality(gpu, links), expected = quality(cpu, links);
      const differences = { linkRmsError: Math.abs(actual.linkRmsError - expected.linkRmsError),
        speedRms: Math.abs(actual.speedRms - expected.speedRms), overlaps: Math.abs(actual.overlaps - expected.overlaps) };
      const proposedQualityPass = differences.linkRmsError <= Math.max(0.1, 0.01 * expected.linkRmsError)
        && differences.speedRms <= Math.max(0.01, 0.05 * expected.speedRms)
        && differences.overlaps <= Math.max(2, 0.05 * expected.overlaps);
      rows.push({ count, topology, links: links.length, actual, expected, differences,
        proposedQualityPass, coordinateFailures, maxCoordinateError, snapshots });
    } finally { integrator.dispose(); pass.dispose(); state.dispose(); }
  }
  return { kind: "unapproved-link-stability-diagnostic", originalGateReplaced: false, rows };
}
