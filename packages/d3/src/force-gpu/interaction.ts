import { Matrix4, Vector2, WebGPUCoordinateSystem, type Camera } from "three/webgpu";
import { Fn, If, Loop, float, storage, uint, uniform, uvec4, vec2, vec4 } from "three/tsl";
import type { ForceState } from "./state";
import { createForceInteractionState, FORCE_NO_SELECTION } from "./interaction-state";

/** Private GPU interaction owner. Inputs are bounded controls, never node data. */
export function createForceInteraction(state: ForceState) {
  const resources = createForceInteractionState(state);
  const identity = new Matrix4();
  const projection = uniform(new Matrix4()), cameraView = uniform(new Matrix4()), model = uniform(new Matrix4());
  const size = uniform(new Vector2(1, 1)), pointer = uniform(new Vector2()), minDepth = uniform(0);
  const nodes = storage(state.buffers.nodes, "vec4", Math.max(1, state.count)).toReadOnly();
  const view = storage(resources.buffers.view, "vec4", 1).toReadOnly();
  const selection = storage(resources.buffers.selection, "uvec4", 1);
  const query = Fn(() => {
    const best = float(22 * 22).toVar(), chosen = uint(FORCE_NO_SELECTION).toVar();
    const inside = pointer.x.greaterThanEqual(0).and(pointer.y.greaterThanEqual(0))
      .and(pointer.x.lessThanEqual(size.x)).and(pointer.y.lessThanEqual(size.y));
    If(inside, () => {
      Loop({ start: uint(0), end: uint(state.count), type: "uint" }, ({ i }) => {
        const transform = view.element(0);
        const xy = nodes.element(i).xy.mul(transform.x).add(transform.yz);
        const clip = projection.mul(cameraView.mul(model.mul(vec4(xy, 0, 1)))).toVar();
        If(clip.w.greaterThan(0).and(clip.z.greaterThanEqual(clip.w.mul(minDepth))).and(clip.z.lessThanEqual(clip.w))
          .and(clip.x.abs().lessThanEqual(clip.w)).and(clip.y.abs().lessThanEqual(clip.w)), () => {
          const screen = vec2(clip.x.div(clip.w).mul(0.5).add(0.5), float(0.5).sub(clip.y.div(clip.w).mul(0.5))).mul(size);
          const delta = screen.sub(pointer), distance = delta.dot(delta);
          If(distance.lessThan(best).or(distance.equal(best).and(i.lessThan(chosen))), () => { best.assign(distance); chosen.assign(i); });
        });
      });
    });
    selection.element(0).x.assign(chosen);
  })().compute(1, [1]).setName("ForcePick");
  const clear = Fn(() => { selection.element(0).assign(uvec4(uint(FORCE_NO_SELECTION), uint(0), uint(0), uint(0))); })()
    .compute(1, [1]).setName("ForceClearSelection");
  let configured = false, disposed = false;
  function alive() { if (disposed || state.disposed) throw new Error("GPU force interaction is disposed"); }
  return {
    state, resources,
    get disposed() { return disposed; },
    configure(camera: Camera, width: number, height: number, matrix = identity) {
      alive();
      if (![width, height].every((v) => Number.isFinite(v) && v > 0 && v <= 32768)
        || ![...camera.projectionMatrix.elements, ...camera.matrixWorldInverse.elements, ...matrix.elements]
          .every((v) => Number.isFinite(v) && Number.isFinite(Math.fround(v)))) throw new RangeError("Invalid GPU interaction viewport");
      projection.value.copy(camera.projectionMatrix); cameraView.value.copy(camera.matrixWorldInverse); model.value.copy(matrix);
      minDepth.value = camera.coordinateSystem === WebGPUCoordinateSystem ? 0 : -1;
      size.value.set(width, height); configured = true;
    },
    pick(x: number, y: number) {
      alive(); if (!configured) throw new Error("GPU interaction viewport is not configured");
      if (![x, y].every((v) => Number.isFinite(v) && Math.abs(v) <= 1e6)) throw new RangeError("Invalid GPU interaction pointer");
      pointer.value.set(x, y); state.renderer.compute(query);
    },
    clear() { alive(); state.renderer.compute(clear); },
    dispose() {
      if (disposed) return; disposed = true;
      const errors: unknown[] = [];
      for (const resource of [query, clear, resources]) { try { resource.dispose(); } catch (error) { errors.push(error); } }
      if (errors.length) throw new AggregateError(errors, "GPU interaction release failed");
    },
  };
}
export type ForceInteraction = ReturnType<typeof createForceInteraction>;
