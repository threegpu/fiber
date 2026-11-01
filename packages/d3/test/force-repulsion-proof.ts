import type { WebGPURenderer } from "three/webgpu";
import { createForceState, type ForceNode } from "../src/force-gpu/state";
import { createForceIntegrator } from "../src/force-gpu/integrator";
import { createRepulsion, type RepulsionOptions } from "../src/force-gpu/repulsion";
import { referenceRepulsion } from "./force-reference";

export async function proveRepulsion(renderer: WebGPURenderer) {
  const fixtures: { name: string; nodes: ForceNode[]; options?: RepulsionOptions }[] = [];
  for (const count of [1, 63, 64, 65, 1024]) fixtures.push({ name: `grid-${count}`,
    nodes: Array.from({ length: count }, (_, i) => ({ x: i % 32 * 3 + i * 0.0001,
      y: Math.floor(i / 32) * 3 + i * 0.001, charge: (i % 3 - 1) * 0.03 })) });
  fixtures.push(
    { name: "analytical-pair", nodes: [{ x: 0, y: 0 }, { x: 3, y: 4 }] },
    { name: "coincident", nodes: Array.from({ length: 65 }, (_, i) => ({ x: 0, y: 0, charge: (i % 3 - 1) * 0.1 })), options: { seed: 123 } },
    { name: "axis-aligned", nodes: Array.from({ length: 65 }, (_, i) => ({ x: i, y: 0, charge: -0.2 })) },
    { name: "clamp", nodes: [{ x: 0, y: 0 }, { x: 0.001, y: 0.002 }], options: { distanceMin: 10 } },
    { name: "cutoff", nodes: [{ x: 0, y: 0 }, { x: 3, y: 4 }], options: { distanceMax: 5 } },
    { name: "positive", nodes: [{ x: -20, y: -10, charge: 10 }, { x: 20, y: 10, charge: 10 }] },
    { name: "zero", nodes: Array.from({ length: 65 }, (_, i) => ({ x: i, y: 0, charge: 0 })) },
    { name: "seed-u32", nodes: [{ x: 0, y: 0 }, { x: 0, y: 0 }], options: { seed: 0xffffffff } },
  );
  const results = [];
  for (const fixture of fixtures) {
    // Initial values must match the uploaded f32 data, independently of GPU results.
    let reference = fixture.nodes.map((n) => ({ ...n, x: Math.fround(n.x), y: Math.fround(n.y),
      vx: 0, vy: 0, charge: Math.fround(n.charge ?? -30) }));
    const state = createForceState(renderer, { nodes: fixture.nodes });
    const pass = createRepulsion(state, fixture.options);
    const integrator = createForceIntegrator(state, { alphaDecay: 0, retention: 1, strengthX: 0, strengthY: 0 }, [pass]);
    const checkpoints = [];
    try {
      for (let step = 1; step <= 5; step++) {
        const deltas = referenceRepulsion(reference, 1, fixture.options);
        reference = reference.map((node, i) => {
          const vx = node.vx + deltas[i].x, vy = node.vy + deltas[i].y;
          return { ...node, x: node.x + vx, y: node.y + vy, vx, vy };
        });
        integrator.step();
        if (step === 1 || step === 5) {
          const actual = new Float32Array(await renderer.getArrayBufferAsync(state.buffers.nodes));
          let maxError = 0;
          reference.forEach((node, i) => {
            for (const [component, key] of ["x", "y", "vx", "vy"].entries()) {
              const expected = node[key as "x" | "y" | "vx" | "vy"];
              const observed = actual[i * 4 + component], error = Math.abs(observed - expected);
              if (!Number.isFinite(observed) || error > 0.001 + 0.0001 * Math.abs(expected)) {
                throw new Error(`repulsion mismatch ${fixture.name}/${step}/${i}/${key}: ${observed} != ${expected}`);
              }
              maxError = Math.max(maxError, error);
            }
          });
          if (state.buffers.nodes.version !== 0) throw new Error("repulsion used CPU position uploads");
          checkpoints.push({ step, maxError });
        }
      }
      results.push({ name: fixture.name, count: state.count, checkpoints });
    } finally { integrator.dispose(); pass.dispose(); state.dispose(); }
  }
  // 3D: one pass on a fresh state. Forces start at zero, so the forces buffer is the repulsion.
  const deep: typeof fixtures = [];
  for (const count of [1, 63, 64, 65, 1024]) deep.push({ name: `grid3-${count}`, nodes: Array.from({ length: count }, (_, i) => ({
    x: i % 32 * 3 + i * 0.0001, y: Math.floor(i / 32) * 3 + i * 0.001, z: i % 7 * 2.5 + i * 0.0003, charge: (i % 3 - 1) * 0.03 })) });
  deep.push(
    { name: "analytical-3d", nodes: [{ x: 0, y: 0, z: 0 }, { x: 3, y: 4, z: 12 }] },
    { name: "coincident-3d", nodes: Array.from({ length: 65 }, (_, i) => ({ x: 0, y: 0, z: 0, charge: (i % 3 - 1) * 0.1 })), options: { seed: 123 } },
    { name: "z-only", nodes: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 5 }] },
    { name: "clamp-3d", nodes: [{ x: 0, y: 0, z: 0 }, { x: 0.001, y: 0.002, z: 0.003 }], options: { distanceMin: 10 } },
    // Distance 13 only counts z: in 2D the pair (distance 5) would repel.
    { name: "cutoff-3d", nodes: [{ x: 0, y: 0, z: 0 }, { x: 3, y: 4, z: 12 }], options: { distanceMax: 13 } },
  );
  for (const fixture of deep) {
    const reference = fixture.nodes.map((n) => ({ ...n, x: Math.fround(n.x), y: Math.fround(n.y), z: Math.fround(n.z!),
      charge: Math.fround(n.charge ?? -30) }));
    const state = createForceState(renderer, { nodes: fixture.nodes }, { dimensions: 3 });
    const pass = createRepulsion(state, fixture.options);
    try {
      renderer.compute(pass);
      const actual = new Float32Array(await renderer.getArrayBufferAsync(state.buffers.forces));
      let maxError = 0;
      referenceRepulsion(reference, 1, fixture.options).forEach((force, i) => {
        for (const [component, key] of (["x", "y", "z"] as const).entries()) {
          const expected = force[key]!, observed = actual[i * 4 + component], error = Math.abs(observed - expected);
          if (!Number.isFinite(observed) || error > 0.001 + 0.0001 * Math.abs(expected)) {
            throw new Error(`3D repulsion mismatch ${fixture.name}/${i}/${key}: ${observed} != ${expected}`);
          }
          maxError = Math.max(maxError, error);
        }
      });
      results.push({ name: fixture.name, count: state.count, checkpoints: [{ step: 1, maxError }] });
    } finally { pass.dispose(); state.dispose(); }
  }
  return results;
}
