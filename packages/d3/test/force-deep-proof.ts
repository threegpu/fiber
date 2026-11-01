import type { WebGPURenderer } from "three/webgpu";
import { createForceState, type ForceLink, type ForceNode } from "../src/force-gpu/state";
import { createForceIntegrator, type ForceControls } from "../src/force-gpu/integrator";
import { createRepulsion } from "../src/force-gpu/repulsion";
import { createLinkForce } from "../src/force-gpu/links";
import { referenceTick } from "./force-reference";

/** Full 3D ticks on the GPU against the CPU reference: positions and velocities in x, y and z. */
export async function proveDeep(renderer: WebGPURenderer) {
  // d3-force-3d's initial spiral, so the cloud starts in depth.
  const spiral = (i: number): ForceNode => {
    const radius = 10 * Math.cbrt(0.5 + i), roll = i * Math.PI * (3 - Math.sqrt(5)), yaw = i * Math.PI * 20 / (9 + Math.sqrt(221));
    return { x: radius * Math.sin(roll) * Math.cos(yaw), y: radius * Math.cos(roll), z: radius * Math.sin(roll) * Math.sin(yaw) };
  };
  const centre: ForceControls = { retention: 0.6, targetX: 5, targetY: -2, targetZ: 3, strengthX: 0.05, strengthY: 0.05, strengthZ: 0.05 };
  const fixtures: { name: string; nodes: ForceNode[]; links: ForceLink[]; controls: ForceControls; forces: boolean }[] = [
    { name: "branch-65", nodes: Array.from({ length: 65 }, (_, i) => spiral(i)),
      links: Array.from({ length: 64 }, (_, i) => ({ source: Math.floor(i / 2), target: i + 1 })), controls: centre, forces: true },
    { name: "chain-1024", nodes: Array.from({ length: 1024 }, (_, i) => spiral(i)),
      links: Array.from({ length: 1023 }, (_, i) => ({ source: i, target: i + 1 })), controls: centre, forces: true },
    { name: "pin-z", nodes: [{ ...spiral(0), fz: 7 }, spiral(1), spiral(2)], links: [{ source: 0, target: 1 }], controls: centre, forces: true },
    { name: "centre-only", nodes: [{ x: 1, y: 2, z: 30, vz: 4 }, { x: -3, y: 0, z: -12, vz: -1 }], links: [], controls: centre, forces: false },
  ];
  const results = [];
  for (const fixture of fixtures) {
    const f = Math.fround;
    let reference = fixture.nodes.map((n) => ({ ...n, x: f(n.fx ?? n.x), y: f(n.fy ?? n.y), z: f(n.fz ?? n.z!), vx: 0, vy: 0, vz: f(n.fz === undefined ? n.vz ?? 0 : 0) }));
    let alpha = 1;
    const state = createForceState(renderer, { nodes: fixture.nodes, links: fixture.links }, { dimensions: 3 });
    const passes = fixture.forces ? [createLinkForce(state), createRepulsion(state)] : [];
    const integrator = createForceIntegrator(state, fixture.controls, passes);
    const checkpoints = [];
    try {
      for (let step = 1; step <= 5; step++) {
        const next = referenceTick(reference, fixture.forces ? fixture.links : [], alpha, fixture.controls,
          fixture.forces ? {} : { distanceMax: 0.0001 });
        reference = next.nodes as typeof reference; alpha = next.alpha;
        integrator.step();
        if (step !== 1 && step !== 5) continue;
        const flat = new Float32Array(await renderer.getArrayBufferAsync(state.buffers.nodes));
        const deep = new Float32Array(await renderer.getArrayBufferAsync(state.buffers.depth!));
        let maxError = 0;
        reference.forEach((node, i) => {
          const observed = { x: flat[i * 4], y: flat[i * 4 + 1], vx: flat[i * 4 + 2], vy: flat[i * 4 + 3], z: deep[i * 4], vz: deep[i * 4 + 1] };
          for (const key of ["x", "y", "z", "vx", "vy", "vz"] as const) {
            const expected = node[key]!, error = Math.abs(observed[key] - expected);
            if (!Number.isFinite(observed[key]) || error > 0.001 + 0.0001 * Math.abs(expected)) {
              throw new Error(`3D tick mismatch ${fixture.name}/${step}/${i}/${key}: ${observed[key]} != ${expected}`);
            }
            maxError = Math.max(maxError, error);
          }
        });
        if (state.buffers.nodes.version !== 0 || state.buffers.depth!.version !== 0) throw new Error("3D tick used CPU position uploads");
        checkpoints.push({ step, maxError });
      }
      results.push({ name: fixture.name, count: state.count, checkpoints });
    } finally { integrator.dispose(); for (const pass of passes) pass.dispose(); state.dispose(); }
  }
  // A z pin set while running holds the node's depth; clearing it lets centring move it again.
  const live = createForceState(renderer, { nodes: [{ x: 0, y: 0, z: 40 }, { x: 30, y: 0, z: -40 }] }, { dimensions: 3 });
  const steps = createForceIntegrator(live, centre);
  try {
    steps.step(); steps.setPin(0, { fz: 5 }); steps.step(); steps.step();
    const held = new Float32Array(await renderer.getArrayBufferAsync(live.buffers.depth!));
    if (held[0] !== 5 || held[1] !== 0 || held[2] !== 5 || held[3] !== 1) throw new Error(`Live z pin did not hold: ${[...held.slice(0, 4)]}`);
    steps.setPin(0, {}); steps.step();
    const freed = new Float32Array(await renderer.getArrayBufferAsync(live.buffers.depth!));
    if (freed[0] === 5 || freed[3] !== 0) throw new Error(`Cleared z pin still held: ${[...freed.slice(0, 4)]}`);
    if (live.buffers.depth!.version !== 0) throw new Error("Live z pin used a CPU depth upload");
    results.push({ name: "pin-z-live", count: live.count, checkpoints: [{ step: 4, maxError: 0 }] });
  } finally { steps.dispose(); live.dispose(); }
  return results;
}
