import type { ForceState } from "./state";
import type { ComputeNode } from "three/webgpu";
import { Fn, If, Loop, float, instanceIndex, localId, select, storage, uint, vec2, vec4,
  workgroupArray, workgroupBarrier } from "three/tsl";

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
  // @types/three omits WorkgroupInfoNode.element(); the installed TSL exposes it.
  const tileData = workgroupArray("vec4", 64) as unknown as {
    element(index: unknown): ReturnType<typeof vec4>;
  };
  const kernel = Fn(() => {
    const active = instanceIndex.lessThan(uint(state.count));
    const position = vec2(0).toVar(), total = vec2(0).toVar();
    If(active, () => { position.assign(nodes.element(instanceIndex).xy); });
    Loop({ start: uint(0), end: uint(groups), type: "uint" }, ({ i: tile }) => {
      // Materialize before the nested loop shadows its counter in generated WGSL.
      const base = tile.mul(uint(64)).toVar(), index = base.add(localId.x);
      If(index.lessThan(uint(state.count)), () => {
        tileData.element(localId.x).assign(vec4(nodes.element(index).xy, charge.element(index), 0));
      }).Else(() => { tileData.element(localId.x).assign(vec4(0)); });
      workgroupBarrier();
      Loop({ start: uint(0), end: uint(64), type: "uint" }, ({ i: lane }) => {
        const other = base.add(lane);
        If(active.and(other.lessThan(uint(state.count))).and(other.notEqual(instanceIndex)), () => {
          const delta = tileData.element(lane).xy.sub(position).toVar();
          const originalDistance = delta.dot(delta);
          If(originalDistance.lessThan(distanceMax * distanceMax), () => {
            const ordered = instanceIndex.lessThan(other);
            const lo = select(ordered, instanceIndex, other), hi = select(ordered, other, instanceIndex);
            const jitter = (axis: number) => {
              const h = lo.add(uint(1)).mul(uint(1664525)).add(hi.add(uint(1)).mul(uint(1013904223)))
                .add(uint(seed)).add(uint(axis * 374761393));
              return float(h.bitAnd(uint(65535))).add(0.5).div(65536).sub(0.5).mul(1e-6)
                .mul(select(instanceIndex.lessThan(other), 1, -1));
            };
            If(delta.x.equal(0), () => { delta.x.assign(jitter(0)); });
            If(delta.y.equal(0), () => { delta.y.assign(jitter(1)); });
            const d2 = delta.dot(delta);
            const denominator = d2.max(d2.sqrt().mul(distanceMin));
            total.addAssign(delta.mul(tileData.element(lane).z).mul(alpha.element(0)).div(denominator));
          });
        });
      });
      workgroupBarrier();
    });
    If(active, () => { forces.element(instanceIndex).xy.addAssign(total); });
    // Explicit dispatch groups: no count-based early return may skip a barrier.
  })().computeKernel([64]).setName("ForceRepulsion");
  kernel.dispatchSize = [groups];
  return kernel;
}
