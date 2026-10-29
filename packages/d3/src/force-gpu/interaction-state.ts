import { StorageBufferAttribute, type BufferAttribute } from "three/webgpu";
import type { ForceState } from "./state";

export const FORCE_NO_SELECTION = 0xffffffff;
export interface ForceInteractionState {
  readonly state: ForceState;
  readonly byteLength: number;
  readonly buffers: Readonly<Record<"selection" | "view" | "drag", StorageBufferAttribute>>;
  readonly disposed: boolean;
  dispose(): void;
}
const live = new WeakSet<ForceState>();

/** GPU-only selection, graph view and temporary drag state. CPU arrays are seeds. */
export function createForceInteractionState(state: ForceState): ForceInteractionState {
  if (state.disposed) throw new Error("GPU force state is disposed");
  if (live.has(state)) throw new Error("GPU force state already has an interaction owner");
  const byteLength = state.dimensions === 3 ? 80 : 64;
  if (state.byteLength + byteLength > state.byteBudget) throw new RangeError("GPU interaction aggregate budget exceeded");
  const backend = state.renderer.backend as unknown as { device: { limits: { maxBufferSize: number; maxStorageBufferBindingSize: number } } };
  const attributes = (state.renderer as unknown as { _attributes: { delete(attribute: BufferAttribute): unknown } })._attributes;
  if (!attributes || typeof attributes.delete !== "function") throw new Error("GPU interaction cannot release storage");
  const { maxBufferSize, maxStorageBufferBindingSize } = backend.device.limits;
  if (![maxBufferSize, maxStorageBufferBindingSize].every((n) => Number.isSafeInteger(n) && n >= 16)) throw new RangeError("GPU interaction buffer limit exceeded");
  const allocated: StorageBufferAttribute[] = [];
  function release() {
    const errors: unknown[] = [];
    for (const attribute of allocated) { try { attributes.delete(attribute); } catch (error) { errors.push(error); } }
    if (errors.length) throw new AggregateError(errors, "GPU interaction storage release failed");
  }
  function allocate(array: Float32Array | Uint32Array, name: string) {
    const attribute = new StorageBufferAttribute(array, 4); attribute.name = `force-${name}`; allocated.push(attribute); return attribute;
  }
  let buffers: ForceInteractionState["buffers"];
  live.add(state);
  try {
    buffers = Object.freeze({
      selection: allocate(new Uint32Array([FORCE_NO_SELECTION, 0, 0, 0]), "selection"),
      view: allocate(new Float32Array([1, 0, 0, 0, 0, 0, 0, 1]), "view"),
      drag: allocate(new Float32Array(state.dimensions === 3 ? 8 : 4), "drag"),
    });
  } catch (error) {
    try { release(); } catch (cleanup) { throw new AggregateError([error, cleanup], "GPU interaction allocation failed"); }
    live.delete(state);
    throw error;
  }
  let disposed = false;
  return { state, byteLength, buffers,
    get disposed() { return disposed; },
    dispose() { if (!disposed) { disposed = true; release(); live.delete(state); } },
  };
}
