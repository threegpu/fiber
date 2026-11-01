import type { ForceState } from "./state";
import type { ComputeNode } from "three/webgpu";
import { Fn, If, Loop, instanceIndex, localId, storage, uint, vec2, vec3, vec4,
  workgroupArray, workgroupBarrier } from "three/tsl";
import { pairJitterNode } from "./pair-jitter";

export interface RepulsionOptions { distanceMin?: number; distanceMax?: number; seed?: number }
export function createRepulsion(state: ForceState, options: RepulsionOptions = {}): ComputeNode {
  if (state.disposed) throw new Error("GPU force state is disposed");
  const { distanceMin = 1, distanceMax = 10000, seed = 0 } = options;
  if (!Number.isFinite(distanceMin) || distanceMin < 0.0001 || distanceMin > 10000 ||
      !Number.isFinite(distanceMax) || distanceMax < distanceMin || distanceMax > 10000 ||
      !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
    throw new RangeError("GPU repulsion requires bounded distances and a u32 seed");
  }
  const capacity = Math.max(1, state.count), groups = Math.max(1, Math.ceil(state.count / 64));
  const nodes = storage(state.buffers.nodes, "vec4", capacity).toReadOnly();
  const charge = storage(state.buffers.charge, "float", capacity).toReadOnly();
  const alpha = storage(state.buffers.alpha, "float", 1).toReadOnly();
  const forces = storage(state.buffers.forces, "vec4", capacity);
  // 3D carries z in the tile's spare w and the forces' spare z; 2D builds the same graph as before.
  const depth = state.dimensions === 3 ? storage(state.buffers.depth!, "vec4", capacity).toReadOnly() : null;
  // @types/three omits WorkgroupInfoNode.element(); the installed TSL exposes it.
  const tileData = workgroupArray("vec4", 64) as unknown as {
    element(index: unknown): ReturnType<typeof vec4>;
  };
  const kernel = Fn(() => {
    const active = instanceIndex.lessThan(uint(state.count));
    const position = (depth ? vec3(0) : vec2(0)).toVar(), total = (depth ? vec3(0) : vec2(0)).toVar();
    If(active, () => {
      position.assign(depth ? vec3(nodes.element(instanceIndex).xy, depth.element(instanceIndex).x) : nodes.element(instanceIndex).xy);
    });
    Loop({ start: uint(0), end: uint(groups), type: "uint" }, ({ i: tile }) => {
      // Materialize before the nested loop shadows its counter in generated WGSL.
      const base = tile.mul(uint(64)).toVar(), index = base.add(localId.x);
      If(index.lessThan(uint(state.count)), () => {
        tileData.element(localId.x).assign(vec4(nodes.element(index).xy, charge.element(index), depth ? depth.element(index).x : 0));
      }).Else(() => { tileData.element(localId.x).assign(vec4(0)); });
      workgroupBarrier();
      Loop({ start: uint(0), end: uint(64), type: "uint" }, ({ i: lane }) => {
        const other = base.add(lane);
        If(active.and(other.lessThan(uint(state.count))).and(other.notEqual(instanceIndex)), () => {
          const tile = tileData.element(lane);
          const delta = (depth ? vec3(tile.xy, tile.w) : tile.xy).sub(position).toVar();
          const originalDistance = delta.dot(delta);
          If(originalDistance.lessThan(distanceMax * distanceMax), () => {
            If(delta.x.equal(0), () => { delta.x.assign(pairJitterNode(instanceIndex, other, 0, seed)); });
            If(delta.y.equal(0), () => { delta.y.assign(pairJitterNode(instanceIndex, other, 1, seed)); });
            if (depth) If(delta.z.equal(0), () => { delta.z.assign(pairJitterNode(instanceIndex, other, 2, seed)); });
            const d2 = delta.dot(delta);
            const denominator = d2.max(d2.sqrt().mul(distanceMin));
            total.addAssign(delta.mul(tileData.element(lane).z).mul(alpha.element(0)).div(denominator));
          });
        });
      });
      workgroupBarrier();
    });
    If(active, () => { (depth ? forces.element(instanceIndex).xyz : forces.element(instanceIndex).xy).addAssign(total); });
    // Explicit dispatch groups: no count-based early return may skip a barrier.
  })().computeKernel([64]).setName("ForceRepulsion");
  kernel.dispatchSize = [groups];
  return kernel;
}
