import type { ComputeNode } from "three/webgpu";
import type { ForceState } from "./state";
import { Fn, If, Loop, instanceIndex, select, storage, uint, vec2 } from "three/tsl";
import { pairJitterNode } from "./pair-jitter";

export function createLinkForce(state: ForceState, seed = 0): ComputeNode {
  if (state.disposed) throw new Error("GPU force state is disposed");
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new RangeError("GPU links require a u32 seed");
  const limits = (state.renderer.backend as unknown as {
    device: { limits: { maxStorageBuffersPerShaderStage: number } };
  }).device.limits;
  if (!Number.isInteger(limits.maxStorageBuffersPerShaderStage) || limits.maxStorageBuffersPerShaderStage < 6) {
    throw new RangeError("GPU links require 6 storage bindings on the owning device");
  }
  const count = Math.max(1, state.count);
  const nodes = storage(state.buffers.nodes, "vec4", count).toReadOnly();
  const alpha = storage(state.buffers.alpha, "float", 1).toReadOnly();
  const offsets = storage(state.buffers.offsets, "uint", state.count + 1).toReadOnly();
  const incidence = storage(state.buffers.incidence, "uvec4", Math.max(1, state.linkCount * 2)).toReadOnly();
  const links = storage(state.buffers.links, "vec4", Math.max(1, state.linkCount)).toReadOnly();
  const forces = storage(state.buffers.forces, "vec4", count);
  return Fn(() => {
    const node = nodes.element(instanceIndex).toVar(), total = vec2(0).toVar();
    Loop({ start: offsets.element(instanceIndex), end: offsets.element(instanceIndex.add(uint(1))), type: "uint" }, ({ i }) => {
      const edge = incidence.element(i), parameters = links.element(edge.y);
      const other = nodes.element(edge.x).toVar();
      const delta = other.xy.add(other.zw).sub(node.xy.add(node.zw)).toVar();
      If(delta.x.equal(0), () => { delta.x.assign(pairJitterNode(instanceIndex, edge.x, 0, seed)); });
      If(delta.y.equal(0), () => { delta.y.assign(pairJitterNode(instanceIndex, edge.x, 1, seed)); });
      const length = delta.dot(delta).sqrt();
      const bias = select(edge.z.greaterThan(uint(0)), parameters.z.oneMinus(), parameters.z);
      const correction = length.sub(parameters.x).div(length).mul(alpha.element(0)).mul(parameters.y).mul(bias);
      total.addAssign(delta.mul(correction));
    });
    // Each node owns its output. All links read the same pre-integration state.
    forces.element(instanceIndex).xy.addAssign(total);
  })().compute(count, [64]).setName("ForceLinks");
}
