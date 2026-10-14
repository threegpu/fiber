import { useThree } from "@react-three/fiber";

/** WebGPU's default maxUniformBufferBindingSize, three's fallback when no backend reports one. */
export const DEFAULT_UNIFORM_BUFFER_LIMIT = 65536;

/** The limit three's node builder reads: renderer.backend.capabilities.getUniformBufferLimit(), else the default. */
export function uniformBufferLimitOf(gl: unknown): number {
  const capabilities = (gl as { backend?: { capabilities?: { getUniformBufferLimit?: () => unknown } } } | undefined)?.backend?.capabilities;
  let limit: unknown;
  try {
    limit = capabilities?.getUniformBufferLimit?.();
  } catch {
    // three reads device.limits, and throws before the device exists. Our Canvas awaits init() before any child
    // mounts, so this is a test double or a custom renderer; the default is the right answer either way.
  }
  return typeof limit === "number" && Number.isFinite(limit) && limit > 0 ? limit : DEFAULT_UNIFORM_BUFFER_LIMIT;
}

/**
 * The most matrices one mesh will be over-allocated to buy shader sharing: 16,384 (1 MiB). three asks the device
 * for its default limits unless an app raises them, so the limit is normally 64 KiB (1,025 matrices). A device or
 * app that raises it would need limit / 64 matrices per mesh (1 GiB limit: 1 GiB for every small batch); past the
 * ceiling a batch keeps its own size, and its own shader, which is the old behaviour and not a new cost.
 */
export const MAX_SHARED_CAPACITY = 16384;

/**
 * The capacity to allocate an InstancedMesh with (`count` stays the number actually drawn).
 *
 * three builds an instanced mesh's matrix access one of two ways (nodes/accessors/Instance.js): when
 * capacity * 64 bytes fits the uniform buffer limit it makes a per-mesh `buffer(...)` node, whose
 * `NodeBuffer_<id>` is baked into the WGSL, so EVERY small InstancedMesh gets its own vertex shader, shader
 * module and render pipeline (/world: 3,000 programs in 30 s, memory growing without bound). Above the limit it
 * reads the matrices as instanced attributes, and the source is identical across meshes, so they share one
 * program. A capacity just over the limit costs about 64 KB of matrices per mesh and buys that sharing.
 */
export function instanceCapacity(count: number, uniformBufferLimit: number = DEFAULT_UNIFORM_BUFFER_LIMIT): number {
  const limit = Number.isFinite(uniformBufferLimit) && uniformBufferLimit > 0 ? uniformBufferLimit : DEFAULT_UNIFORM_BUFFER_LIMIT;
  const shared = Math.floor(limit / 64) + 1;
  return shared > MAX_SHARED_CAPACITY ? count : Math.max(count, shared);
}

/** `instanceCapacity` for the current renderer's limit. Pass the result to `new InstancedMesh(g, m, capacity)` and set `mesh.count`. */
export function useInstanceCapacity(count: number): number {
  const limit = useThree((state) => uniformBufferLimitOf(state.gl));
  return instanceCapacity(count, limit);
}
