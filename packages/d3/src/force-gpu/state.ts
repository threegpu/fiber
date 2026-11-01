import { StorageBufferAttribute, type BufferAttribute, type WebGPURenderer } from "three/webgpu";

export const FORCE_MAX_NODES = 1024;
export const FORCE_MAX_LINKS = 8192;
const MAX_BYTES = 1 << 20;

export interface ForceNode {
  x: number; y: number; vx?: number; vy?: number;
  fx?: number; fy?: number; charge?: number;
  /** 3D only, where z is required. */
  z?: number; vz?: number; fz?: number;
}
export interface ForceLink { source: number; target: number; distance?: number; strength?: number }
export interface ForceGraph { nodes: readonly ForceNode[]; links?: readonly ForceLink[] }
type BufferName = "nodes" | "pins" | "forces" | "charge" | "alpha" | "offsets" | "incidence" | "links" | "endpoints";
export type ForceDimensions = 2 | 3;
export interface ForceState {
  readonly renderer: WebGPURenderer;
  readonly count: number;
  readonly dimensions: ForceDimensions;
  readonly linkCount: number;
  readonly byteLength: number;
  readonly byteBudget: number;
  /** 3D adds depth: (z, vz, fz, pinned) per node. The 2D layout never changes. */
  readonly buffers: Readonly<Record<BufferName, StorageBufferAttribute>> & { readonly depth?: StorageBufferAttribute };
  readonly disposed: boolean;
  dispose(): void;
}

function finite(value: number, low: number, high: number, label: string): number {
  if (!Number.isFinite(value) || value < low || value > high || !Number.isFinite(Math.fround(value))) {
    throw new RangeError(`GPU force ${label} must be finite in [${low}, ${high}]`);
  }
  return Math.fround(value);
}

/** Private, bounded preparation. CPU arrays are seeds, never a live position mirror. */
export function createForceState(
  renderer: WebGPURenderer,
  graph: ForceGraph,
  options: { alpha?: number; maxBytes?: number; dimensions?: ForceDimensions } = {},
): ForceState {
  const backend = renderer.backend as unknown as {
    isWebGPUBackend?: boolean;
    device?: { limits: { maxBufferSize: number; maxStorageBufferBindingSize: number } };
  };
  const attributes = (renderer as WebGPURenderer & {
    _attributes?: { delete(attribute: BufferAttribute): unknown } | null;
  })._attributes;
  if (!renderer.isWebGPURenderer || !renderer.hasInitialized() || !backend?.isWebGPUBackend || !backend.device) {
    throw new Error("GPU force requires an initialized WebGPU owner");
  }
  if (!attributes || typeof attributes.delete !== "function") {
    throw new Error("GPU force cannot release storage buffers");
  }
  const limits = backend.device.limits;
  if (!limits || !Number.isSafeInteger(limits.maxBufferSize) || limits.maxBufferSize <= 0 ||
      !Number.isSafeInteger(limits.maxStorageBufferBindingSize) || limits.maxStorageBufferBindingSize <= 0) {
    throw new Error("GPU force owner has invalid buffer limits");
  }
  const count = graph.nodes.length, edges = graph.links ?? [];
  if (count > FORCE_MAX_NODES || edges.length > FORCE_MAX_LINKS) {
    throw new RangeError("GPU force graph exceeds node/link cap");
  }
  const alpha = finite(options.alpha ?? 1, 0, 1, "alpha"), dimensions = options.dimensions ?? 2;
  if (dimensions !== 2 && dimensions !== 3) throw new RangeError("GPU force dimensions must be 2 or 3");
  const maxBytes = options.maxBytes ?? MAX_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || maxBytes > MAX_BYTES) {
    throw new RangeError("GPU force budget must be a positive integer <= 1 MiB");
  }
  // Read and validate once: accessors and mutable caller objects cannot change
  // values between validation, packing and allocation.
  const nodes = Array.from(graph.nodes, (n) => {
    const { x, y, vx = 0, vy = 0, fx, fy, charge = -30, z = NaN, vz = 0, fz } = n;
    // A flat start never leaves the plane: every z force is exactly zero. So 3D needs z.
    const depth = dimensions === 3 ? {
      z: finite(z, -10000, 10000, "z"), vz: finite(vz, -10000, 10000, "vz"),
      fz: fz === undefined ? undefined : finite(fz, -10000, 10000, "fz"),
    } : undefined;
    return { depth,
      x: finite(x, -10000, 10000, "x"), y: finite(y, -10000, 10000, "y"),
      vx: finite(vx, -10000, 10000, "vx"), vy: finite(vy, -10000, 10000, "vy"),
      fx: fx === undefined ? undefined : finite(fx, -10000, 10000, "fx"),
      fy: fy === undefined ? undefined : finite(fy, -10000, 10000, "fy"),
      charge: finite(charge, -100, 100, "charge"),
    };
  });
  const degree = new Uint32Array(count);
  const links = Array.from(edges, (edge) => {
    const { source, target, distance: inputDistance = 30, strength: inputStrength } = edge;
    if (!Number.isInteger(source) || !Number.isInteger(target) || source < 0 || target < 0 ||
        source >= count || target >= count || source === target) {
      throw new RangeError("GPU force link requires distinct in-range node indexes");
    }
    const distance = finite(inputDistance, 0, 10000, "link distance");
    const strength = inputStrength === undefined ? undefined : finite(inputStrength, 0, 1, "link strength");
    degree[source]++; degree[target]++;
    return { source, target, distance, strength };
  });
  const sizes: Partial<Record<BufferName | "depth", [number, number, boolean?]>> = {
    nodes: [Math.max(1, count), 4], pins: [Math.max(1, count), 4],
    forces: [Math.max(1, count), 4], charge: [Math.max(1, count), 1], alpha: [1, 1],
    offsets: [count + 1, 1, true], incidence: [Math.max(1, links.length * 2), 4, true],
    links: [Math.max(1, links.length), 4],
    endpoints: [Math.max(1, links.length), 2, true],
    ...(dimensions === 3 ? { depth: [Math.max(1, count), 4] as [number, number] } : {}),
  };
  let byteLength = 0;
  for (const [length, size] of Object.values(sizes) as [number, number][]) {
    const bytes = length * size * 4;
    if (bytes > limits.maxBufferSize || bytes > limits.maxStorageBufferBindingSize) {
      throw new RangeError("GPU force buffer limit exceeded");
    }
    byteLength += bytes;
  }
  if (byteLength > maxBytes) throw new RangeError("GPU force aggregate budget exceeded");

  const buffers = {} as Record<BufferName, StorageBufferAttribute> & { depth?: StorageBufferAttribute };
  const allocated: StorageBufferAttribute[] = [];
  function release(): void {
    const errors: unknown[] = [];
    for (const attribute of allocated) {
      try { attributes!.delete(attribute); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, "GPU force storage release failed");
  }
  try {
    for (const name of Object.keys(sizes) as (keyof typeof sizes)[]) {
      const [length, size, unsigned] = sizes[name]!;
      const array = unsigned ? new Uint32Array(length * size) : new Float32Array(length * size);
      const attribute = new StorageBufferAttribute(array, size); attribute.name = `force-${name}`;
      allocated.push(attribute); buffers[name] = attribute;
    }
    const data = buffers.nodes.array, pins = buffers.pins.array;
    nodes.forEach((n, i) => {
      data.set([n.fx ?? n.x, n.fy ?? n.y, n.fx === undefined ? n.vx : 0, n.fy === undefined ? n.vy : 0], i * 4);
      pins.set([n.fx ?? 0, n.fy ?? 0, Number(n.fx !== undefined), Number(n.fy !== undefined)], i * 4);
      buffers.charge.array[i] = n.charge;
      if (n.depth) buffers.depth!.array.set([n.depth.fz ?? n.depth.z, n.depth.fz === undefined ? n.depth.vz : 0, n.depth.fz ?? 0, Number(n.depth.fz !== undefined)], i * 4);
    });
    buffers.alpha.array[0] = alpha;
    const offsets = buffers.offsets.array;
    for (let i = 0; i < count; i++) offsets[i + 1] = offsets[i] + degree[i];
    const cursor = new Uint32Array(offsets.slice(0, count));
    links.forEach((edge, i) => {
      buffers.endpoints.array.set([edge.source, edge.target], i * 2);
      const bias = degree[edge.source] / (degree[edge.source] + degree[edge.target]);
      buffers.links.array.set([edge.distance, edge.strength ?? 1 / Math.min(degree[edge.source], degree[edge.target]), bias, 0], i * 4);
      buffers.incidence.array.set([edge.target, i, 1, 0], cursor[edge.source]++ * 4);
      buffers.incidence.array.set([edge.source, i, 0, 0], cursor[edge.target]++ * 4);
    });
  } catch (error) {
    try { release(); } catch (cleanup) { throw new AggregateError([error, cleanup], "GPU force preparation and release failed"); }
    throw error;
  }
  let disposed = false;
  return {
    renderer, count, dimensions, linkCount: links.length, byteLength, byteBudget: maxBytes, buffers: Object.freeze(buffers),
    get disposed() { return disposed; },
    dispose() { if (!disposed) { disposed = true; release(); } },
  };
}
