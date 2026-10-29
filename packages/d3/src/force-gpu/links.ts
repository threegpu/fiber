import type { ComputeNode, Node } from "three/webgpu";
import type { ForceState } from "./state";
import { Fn, If, Loop, instanceIndex, select, storage, uint, vec2, vec3 } from "three/tsl";
import { pairJitterNode } from "./pair-jitter";

export function createLinkForce(state: ForceState, seed = 0): ComputeNode {
  if (state.disposed) throw new Error("GPU force state is disposed");
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new RangeError("GPU links require a u32 seed");
  const limits = (state.renderer.backend as unknown as {
    device: { limits: { maxStorageBuffersPerShaderStage: number } };
  }).device.limits;
  const bindings = state.dimensions === 3 ? 7 : 6;
  if (!Number.isInteger(limits.maxStorageBuffersPerShaderStage) || limits.maxStorageBuffersPerShaderStage < bindings) {
    throw new RangeError(`GPU links require ${bindings} storage bindings on the owning device`);
  }
  const count = Math.max(1, state.count);
  const nodes = storage(state.buffers.nodes, "vec4", count).toReadOnly();
  const alpha = storage(state.buffers.alpha, "float", 1).toReadOnly();
  const offsets = storage(state.buffers.offsets, "uint", state.count + 1).toReadOnly();
  const incidence = storage(state.buffers.incidence, "uvec4", Math.max(1, state.linkCount * 2)).toReadOnly();
  const links = storage(state.buffers.links, "vec4", Math.max(1, state.linkCount)).toReadOnly();
  const forces = storage(state.buffers.forces, "vec4", count);
  // 3D adds z + vz from the depth buffer and writes the forces' spare z; 2D builds the same graph as before.
  const depth = state.dimensions === 3 ? storage(state.buffers.depth!, "vec4", count).toReadOnly() : null;
  const ahead = (index: Parameters<typeof nodes.element>[0], node: Node<"vec4">) =>
    depth ? vec3(node.xy.add(node.zw), depth.element(index).x.add(depth.element(index).y)) : node.xy.add(node.zw);
  return Fn(() => {
    const node = nodes.element(instanceIndex).toVar(), total = (depth ? vec3(0) : vec2(0)).toVar();
    Loop({ start: offsets.element(instanceIndex), end: offsets.element(instanceIndex.add(uint(1))), type: "uint" }, ({ i }) => {
      const edge = incidence.element(i), parameters = links.element(edge.y);
      const other = nodes.element(edge.x).toVar();
      const delta = ahead(edge.x, other).sub(ahead(instanceIndex, node)).toVar();
      If(delta.x.equal(0), () => { delta.x.assign(pairJitterNode(instanceIndex, edge.x, 0, seed)); });
      If(delta.y.equal(0), () => { delta.y.assign(pairJitterNode(instanceIndex, edge.x, 1, seed)); });
      if (depth) If(delta.z.equal(0), () => { delta.z.assign(pairJitterNode(instanceIndex, edge.x, 2, seed)); });
      const length = delta.dot(delta).sqrt();
      const bias = select(edge.z.greaterThan(uint(0)), parameters.z.oneMinus(), parameters.z);
      const correction = length.sub(parameters.x).div(length).mul(alpha.element(0)).mul(parameters.y).mul(bias);
      total.addAssign(delta.mul(correction));
    });
    // Each node owns its output. All links read the same pre-integration state.
    (depth ? forces.element(instanceIndex).xyz : forces.element(instanceIndex).xy).addAssign(total);
  })().compute(count, [64]).setName("ForceLinks");
}
