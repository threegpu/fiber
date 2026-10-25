import type { WebGPURenderer } from "three/webgpu";
import { createForceState, type ForceNode, type ForceLink } from "../src/force-gpu/state";
import { createForceIntegrator } from "../src/force-gpu/integrator";
import { createLinkForce } from "../src/force-gpu/links";
import { referenceLinks, referenceLinksF32 } from "./force-reference";

export function assertFiniteForceSnapshot(values: ArrayLike<number>, count: number) {
  if (values.length !== count * 4) throw new Error("GPU force snapshot has missing components");
  for (let i = 0; i < values.length; i++) if (!Number.isFinite(values[i])) {
    throw new Error("GPU force snapshot contains nonfinite components");
  }
}

export async function proveLinks(renderer: WebGPURenderer, kernelOnly = false) {
  const fixtures: { name: string; nodes: ForceNode[]; links: ForceLink[] }[] = [];
  for (const count of [1, 63, 64, 65, 1024]) fixtures.push({ name: `chain-${count}`,
    nodes: Array.from({ length: count }, (_, i) => ({ x: i % 32 * 3, y: Math.floor(i / 32) * 3 + i * 0.001 })),
    links: Array.from({ length: count - 1 }, (_, i) => ({ source: i, target: i + 1 })),
  });
  const pair = [{ x: 0, y: 0 }, { x: 3, y: 4 }];
  fixtures.push(
    { name: "analytical-pair", nodes: pair, links: [{ source: 0, target: 1 }] },
    { name: "independent", nodes: [...pair, { x: 10, y: 10 }, { x: 16, y: 18 }], links: [{ source: 0, target: 1 }, { source: 2, target: 3 }] },
    { name: "star", nodes: Array.from({ length: 65 }, (_, i) => ({ x: i % 8 * 5, y: Math.floor(i / 8) * 5 })), links: Array.from({ length: 64 }, (_, i) => ({ source: 0, target: i + 1 })) },
    { name: "dense-cap", nodes: Array.from({ length: 128 }, (_, i) => ({ x: i % 16 * 5, y: Math.floor(i / 16) * 5 })),
      links: Array.from({ length: 8192 }, (_, i) => ({ source: Math.floor(i / 64), target: (Math.floor(i / 64) + i % 64 + 1) % 128 })) },
    { name: "pinned", nodes: [{ x: -4, y: -3, fx: 0 }, { x: 3, y: 4, fy: 0 }, { x: 5, y: 10 }], links: [{ source: 0, target: 1 }, { source: 0, target: 2 }] },
    { name: "coincident", nodes: [{ x: 0, y: 0 }, { x: 0, y: 0 }], links: [{ source: 0, target: 1 }] },
    { name: "reversed", nodes: pair, links: [{ source: 1, target: 0 }] },
    { name: "disconnected", nodes: [...pair, { x: 10, y: 10, vx: 1 }, { x: 16, y: 18, vy: -1 }], links: [{ source: 0, target: 1 }] },
  );
  const results = [];
  let highPrecisionFailures = 0, float32Failures = 0;
  for (const fixture of fixtures) {
    let reference: ForceNode[] = fixture.nodes.map((n) => ({ ...n,
      x: Math.fround(n.fx ?? n.x), y: Math.fround(n.fy ?? n.y),
      vx: n.fx === undefined ? Math.fround(n.vx ?? 0) : 0, vy: n.fy === undefined ? Math.fround(n.vy ?? 0) : 0,
    }));
    const state = createForceState(renderer, fixture);
    let reference32 = reference.map((n) => ({ ...n }));
    const pass = createLinkForce(state);
    const inspectForce = fixture.name === "chain-1024";
    const integrator = createForceIntegrator(state, { alphaDecay: 0, retention: 1, strengthX: 0, strengthY: 0 }, inspectForce ? [] : [pass]);
    const checkpoints = [];
    let maxLocal64 = 0, maxLocal32 = 0, localFailures64 = 0, localFailures32 = 0;
    let maxForceError64 = 0, maxForceError32 = 0, forceFailures = 0;
    try {
      for (let step = 1; step <= 5; step++) {
        // Diagnostic only: each oracle starts from the identical previous GPU
        // snapshot. These reads never feed CPU results back into the simulation.
        const prior = step === 1 ? state.buffers.nodes.array
          : new Float32Array(await renderer.getArrayBufferAsync(state.buffers.nodes));
        assertFiniteForceSnapshot(prior, state.count);
        const sameState = fixture.nodes.map((n, i) => ({ ...n,
          x: prior[i * 4], y: prior[i * 4 + 1], vx: prior[i * 4 + 2], vy: prior[i * 4 + 3],
        }));
        const local64 = referenceLinks(sameState, fixture.links, 1), local32 = referenceLinksF32(sameState, fixture.links, 1);
        const delta = referenceLinks(reference, fixture.links, 1);
        reference = reference.map((node, i) => {
          let vx = (node.vx ?? 0) + delta[i].x, vy = (node.vy ?? 0) + delta[i].y;
          let x = node.x + vx, y = node.y + vy;
          if (node.fx !== undefined) { x = node.fx; vx = 0; }
          if (node.fy !== undefined) { y = node.fy; vy = 0; }
          return { ...node, x, y, vx, vy };
        });
        const delta32 = referenceLinksF32(reference32, fixture.links, 1);
        reference32 = reference32.map((node, i) => {
          const vx = node.fx === undefined ? Math.fround((node.vx ?? 0) + delta32[i].x) : 0;
          const vy = node.fy === undefined ? Math.fround((node.vy ?? 0) + delta32[i].y) : 0;
          return { ...node, x: node.fx ?? Math.fround(node.x + vx), y: node.fy ?? Math.fround(node.y + vy), vx, vy };
        });
        if (inspectForce) {
          // alphaDecay=0 and alpha=1: moving this pass before the cooling no-op
          // isolates force output without changing the stress-case algorithm.
          renderer.compute(pass);
          const force = new Float32Array(await renderer.getArrayBufferAsync(state.buffers.forces));
          assertFiniteForceSnapshot(force, state.count);
          sameState.forEach((_, i) => {
            for (const [axis, key] of ["x", "y"].entries()) {
              const expected64 = local64[i][key as "x" | "y"], expected32 = local32[i][key as "x" | "y"];
              const error64 = Math.abs(force[i * 4 + axis] - expected64), error32 = Math.abs(force[i * 4 + axis] - expected32);
              maxForceError64 = Math.max(maxForceError64, error64); maxForceError32 = Math.max(maxForceError32, error32);
              if (error64 > 0.001 + 0.0001 * Math.abs(expected64) || error32 > 0.001 + 0.0001 * Math.abs(expected32)) forceFailures++;
            }
          });
        }
        integrator.step();
        const snapshot = new Float32Array(await renderer.getArrayBufferAsync(state.buffers.nodes));
        assertFiniteForceSnapshot(snapshot, state.count);
        sameState.forEach((n, i) => {
          for (const [dv, f32] of [[local64[i], false], [local32[i], true]] as const) {
            const round = f32 ? Math.fround : (x: number) => x;
            const vx = n.fx === undefined ? round(n.vx + dv.x) : 0;
            const vy = n.fy === undefined ? round(n.vy + dv.y) : 0;
            const expected = [n.fx ?? round(n.x + vx), n.fy ?? round(n.y + vy), vx, vy];
            expected.forEach((e, k) => {
              const error = Math.abs(snapshot[i * 4 + k] - e);
              if (!Number.isFinite(e)) throw new Error("GPU force same-state oracle became nonfinite");
              if (f32) { maxLocal32 = Math.max(maxLocal32, error); if (error > 0.001 + 0.0001 * Math.abs(e)) localFailures32++; }
              else { maxLocal64 = Math.max(maxLocal64, error); if (error > 0.001 + 0.0001 * Math.abs(e)) localFailures64++; }
            });
          }
        });
        if (step === 1 || step === 5) {
          const actual = snapshot;
          let maxError = 0, maxFloat32Error = 0, failed64 = 0, failed32 = 0;
          reference.forEach((node, i) => {
            for (const [component, key] of ["x", "y", "vx", "vy"].entries()) {
              const expected = node[key as "x" | "y" | "vx" | "vy"]!;
              const observed = actual[i * 4 + component], error = Math.abs(observed - expected);
              const expected32 = reference32[i][key as "x" | "y" | "vx" | "vy"]!;
              const error32 = Math.abs(observed - expected32);
              if (!Number.isFinite(observed) || error > 0.001 + 0.0001 * Math.abs(expected)) failed64++;
              if (!Number.isFinite(observed) || error32 > 0.001 + 0.0001 * Math.abs(expected32)) failed32++;
              maxError = Math.max(maxError, error);
              maxFloat32Error = Math.max(maxFloat32Error, error32);
            }
          });
          if (state.buffers.nodes.version !== 0) throw new Error("links used CPU position uploads");
          highPrecisionFailures += failed64; float32Failures += failed32;
          checkpoints.push({ step, maxError, maxFloat32Error, failed64, failed32 });
        }
      }
      results.push({ name: fixture.name, count: state.count, links: state.linkCount,
        maxLocal64, maxLocal32, localFailures64, localFailures32,
        inspectedForce: inspectForce, maxForceError64, maxForceError32, forceFailures, checkpoints });
    } finally { integrator.dispose(); pass.dispose(); state.dispose(); }
  }
  if (highPrecisionFailures) {
    console.info("LINK_DIAGNOSTICS " + JSON.stringify({ highPrecisionFailures, float32Failures, results }));
    if (!kernelOnly) throw new Error(`link precision gate failed: ${highPrecisionFailures} f64 mismatches; diagnostic f32 mismatches: ${float32Failures}`);
  }
  if (kernelOnly && results.some((r) => r.localFailures64 || r.localFailures32 || r.forceFailures)) {
    throw new Error("GPU link same-state force/integration accuracy failed");
  }
  return results;
}
