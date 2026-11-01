import { Matrix4, Vector2, WebGPUCoordinateSystem, type Camera, type Node } from "three/webgpu";
import { Fn, If, Loop, atan, float, select, storage, uint, uniform, uvec4, vec2, vec3, vec4 } from "three/tsl";
import type { ForceState } from "./state";
import { createForceInteractionState, FORCE_NO_SELECTION } from "./interaction-state";
import { forceCompose, forceRotate, forceViewTransform } from "./view";

/** Private GPU interaction owner. Inputs are bounded controls, never node data. */
export function createForceInteraction(state: ForceState, { radius = 3 }: { radius?: number } = {}) {
  if (!Number.isFinite(radius) || radius <= 0 || radius > 10000) throw new RangeError("GPU interaction node radius must be in (0,10000]");
  const resources = createForceInteractionState(state);
  const identity = new Matrix4();
  const projection = uniform(new Matrix4()), cameraView = uniform(new Matrix4()), model = uniform(new Matrix4());
  const size = uniform(new Vector2(1, 1)), pointer = uniform(new Vector2()), second = uniform(new Vector2()), minDepth = uniform(0);
  const perspective = uniform(0);
  const nodes = storage(state.buffers.nodes, "vec4", Math.max(1, state.count));
  const view = storage(resources.buffers.view, "vec4", 2), placed = forceViewTransform(view.element(0), view.element(1));
  const selection = storage(resources.buffers.selection, "uvec4", 1);
  // 3D: node depth, and a second drag vec4 whose x is the grab offset in z. One binding per buffer per dispatch.
  const depth = state.dimensions === 3 ? storage(state.buffers.depth!, "vec4", Math.max(1, state.count)) : null;
  const drag = storage(resources.buffers.drag, "vec4", depth ? 2 : 1), alpha = storage(state.buffers.alpha, "float", 1);
  const dragDepth = depth ? drag.element(1) : null;
  const centreOf = (i: Node<"uint">) => depth ? placed.world3(vec3(nodes.element(i).xy, depth.element(i).x)) : placed.world(nodes.element(i).xy);
  const clipOf = (world: Node<"vec3">) => projection.mul(cameraView.mul(model.mul(vec4(world, 1))));
  const screenOf = (clip: Node<"vec4">) => vec2(clip.x.div(clip.w).mul(0.5).add(0.5), float(0.5).sub(clip.y.div(clip.w).mul(0.5))).mul(size);
  const ray = (point: Node<"vec2"> = pointer) => {
    const ndc = vec2(point.x.div(size.x).mul(2).sub(1), float(1).sub(point.y.div(size.y).mul(2)));
    const inverse = model.inverse().mul(cameraView.inverse()).mul(projection.inverse());
    const near = inverse.mul(vec4(ndc, minDepth, 1)).toVar(), far = inverse.mul(vec4(ndc, 1, 1)).toVar();
    const origin = near.xyz.div(near.w);
    return { origin, direction: far.xyz.div(far.w).sub(origin) };
  };
  const planePoint = (point: Node<"vec2"> = pointer) => {
    const { origin: a, direction: delta } = ray(point);
    return a.xy.sub(delta.xy.mul(a.z).div(delta.z));
  };
  // Where a ray meets the turned graph plane. A ray within ~3 degrees of the plane does not count.
  const planeHit = ({ origin, direction }: ReturnType<typeof ray>) => {
    const t = view.element(0).yzw, normal = forceRotate(view.element(1), vec3(0, 0, 1)), facing = direction.dot(normal).toVar();
    return { hit: origin.add(direction.mul(t.sub(origin).dot(normal).div(facing))),
      valid: facing.abs().greaterThan(direction.length().mul(0.05)) };
  };
  // The finger on the turned graph plane, in graph units.
  const graphPoint = () => {
    const q = view.element(1), { hit, valid } = planeHit(ray());
    return { point: forceRotate(vec4(q.xyz.negate(), q.w), hit.sub(view.element(0).yzw)).xy.div(view.element(0).x), valid };
  };
  // Orbit and pinch turn about the graph point on a ray, so what is under it stays; edge-on, the ray point at the graph's depth.
  const pivotOn = (line: ReturnType<typeof ray>) => {
    const { hit, valid } = planeHit(line), along = line.direction.normalize();
    return select(valid, hit, line.origin.add(along.mul(view.element(0).yzw.sub(line.origin).dot(along)))).toVar();
  };
  // 3D pivots on a ray at the cloud centre's depth, but at least one link length (30 graph units) ahead,
  // so a pinch keeps flying you through the centre instead of creeping up on it.
  const pivot3 = (line: ReturnType<typeof ray>) => {
    const along = line.direction.normalize(), reach = view.element(0).yzw.sub(line.origin);
    return line.origin.add(along.mul(reach.dot(along).max(reach.length().mul(0.2)).max(view.element(0).x.mul(30)))).toVar();
  };
  const bounded = (point: Node<"vec2">) => point.x.abs().lessThanEqual(10000).and(point.y.abs().lessThanEqual(10000));
  const startPan = () => {
    const point = planePoint().toVar();
    If(bounded(point), () => {
      selection.element(0).y.assign(uint(2));
      drag.element(0).assign(vec4(view.element(0).yz, point));
    });
  };
  const startOrbit = () => { selection.element(0).y.assign(uint(4)); drag.element(0).xy.assign(pointer); };
  // 3D drag moves in the screen-parallel plane through the node: the finger's point there, in graph units.
  const deepPoint = (world: Node<"vec3">) => {
    const finger = ray(), forward = ray(size.mul(0.5)).direction, q = view.element(1);
    const hit = finger.origin.add(finger.direction.mul(world.sub(finger.origin).dot(forward).div(finger.direction.dot(forward))));
    return forceRotate(vec4(q.xyz.negate(), q.w), hit.sub(view.element(0).yzw)).div(view.element(0).x);
  };
  const deepBounded = (point: Node<"vec3">) => bounded(point.xy).and(point.z.abs().lessThanEqual(10000));
  const query = Fn(() => {
    const best = float(22 * 22).toVar(), chosen = uint(FORCE_NO_SELECTION).toVar();
    // 3D: the front-most node whose drawn disc holds the finger wins; else the nearest centre, as in 2D.
    const front = float(3).toVar(), cover = uint(FORCE_NO_SELECTION).toVar();
    const inside = pointer.x.greaterThanEqual(0).and(pointer.y.greaterThanEqual(0))
      .and(pointer.x.lessThanEqual(size.x)).and(pointer.y.lessThanEqual(size.y));
    If(inside, () => {
      Loop({ start: uint(0), end: uint(state.count), type: "uint" }, ({ i }) => {
        const centre = centreOf(i).toVar(), clip = clipOf(centre).toVar();
        If(clip.w.greaterThan(0).and(clip.z.greaterThanEqual(clip.w.mul(minDepth))).and(clip.z.lessThanEqual(clip.w))
          .and(clip.x.abs().lessThanEqual(clip.w)).and(clip.y.abs().lessThanEqual(clip.w)), () => {
          const screen = screenOf(clip).toVar();
          const delta = screen.sub(pointer), distance = delta.dot(delta);
          If(distance.lessThan(best).or(distance.equal(best).and(i.lessThan(chosen))), () => { best.assign(distance); chosen.assign(i); });
          if (depth) {
            const reach = screenOf(clipOf(centre.add(vec3(placed.scale.mul(radius), 0, 0)))).sub(screen), near = clip.z.div(clip.w);
            If(distance.lessThanEqual(reach.dot(reach)).and(near.lessThan(front).or(near.equal(front).and(i.lessThan(cover)))), () => {
              front.assign(near); cover.assign(i);
            });
          }
        });
      });
    });
    selection.element(0).x.assign(depth ? select(cover.lessThan(uint(state.count)), cover, chosen) : chosen);
  })().compute(1, [1]).setName("ForcePick");
  const clear = Fn(() => { selection.element(0).assign(uvec4(uint(FORCE_NO_SELECTION), uint(0), uint(0), uint(0))); })()
    .compute(1, [1]).setName("ForceClearSelection");
  const begin = Fn(() => {
    selection.element(0).y.assign(uint(0));
    If(selection.element(0).x.lessThan(uint(state.count)), () => {
      const node = nodes.element(selection.element(0).x);
      if (depth && dragDepth) {
        const held = vec3(node.xy, depth.element(selection.element(0).x).x).toVar(), point = deepPoint(placed.world3(held)).toVar();
        If(deepBounded(point), () => {
          const offset = held.sub(point);
          drag.element(0).assign(vec4(offset.xy, held.xy)); dragDepth.x.assign(offset.z);
          selection.element(0).y.assign(uint(1)); alpha.element(0).assign(alpha.element(0).max(0.3));
        });
      } else {
        const grab = graphPoint(), point = grab.point.toVar();
        If(grab.valid.and(bounded(point)), () => {
          drag.element(0).assign(vec4(node.xy.sub(point), node.xy));
          selection.element(0).y.assign(uint(1)); alpha.element(0).assign(alpha.element(0).max(0.3));
        });
      }
    }).Else(startOrbit);
  })().compute(1, [1]).setName("ForceBeginDrag");
  const pan = Fn(startPan)().compute(1, [1]).setName("ForceBeginPan");
  const move = Fn(() => {
    If(selection.element(0).y.equal(uint(1)).and(selection.element(0).x.lessThan(uint(state.count))), () => {
      if (depth && dragDepth) {
        const index = selection.element(0).x, held = vec3(drag.element(0).zw, depth.element(index).x);
        const target = deepPoint(placed.world3(held)).add(vec3(drag.element(0).xy, dragDepth.x)).toVar();
        If(deepBounded(target), () => {
          drag.element(0).zw.assign(target.xy); nodes.element(index).assign(vec4(target.xy, 0, 0));
          depth.element(index).xy.assign(vec2(target.z, 0)); alpha.element(0).assign(alpha.element(0).max(0.3));
        });
      } else {
        const finger = graphPoint(), target = finger.point.add(drag.element(0).xy).toVar();
        If(finger.valid.and(bounded(target)), () => {
          drag.element(0).zw.assign(target); nodes.element(selection.element(0).x).assign(vec4(target, 0, 0));
          alpha.element(0).assign(alpha.element(0).max(0.3));
        });
      }
    });
    If(selection.element(0).y.equal(uint(2)), () => {
      const point = planePoint().toVar();
      If(bounded(point), () => { view.element(0).yz.assign(drag.element(0).xy.add(point).sub(drag.element(0).zw).clamp(-10000, 10000)); });
    });
    // Orbit: the near side follows the finger, about the screen-centre ray at the graph's depth.
    If(selection.element(0).y.equal(uint(4)), () => {
      const from = ray(drag.element(0).xy), to = ray(), centre = ray(size.mul(0.5));
      const motion = to.origin.sub(from.origin).toVar(), toward = centre.direction.normalize().negate().toVar();
      const travel = pointer.sub(drag.element(0).xy).length().toVar();
      If(travel.greaterThan(0).and(motion.dot(motion).greaterThan(1e-12)), () => {
        const half = travel.mul(Math.PI / 2).div(size.x.min(size.y));
        const turn = vec4(toward.cross(motion).normalize().mul(half.sin()), half.cos()).toVar();
        const t = view.element(0).yzw.toVar(), pivot = depth ? pivot3(centre) : pivotOn(centre);
        view.element(0).yzw.assign(pivot.add(forceRotate(turn, t.sub(pivot))).clamp(-10000, 10000));
        view.element(1).assign(forceCompose(turn, view.element(1)).normalize());
      });
      drag.element(0).xy.assign(pointer);
    });
  })().compute(1, [1]).setName("ForceMoveDrag");
  const pinchBegin = Fn(() => {
    selection.element(0).y.assign(uint(0));
    If(pointer.sub(second).length().greaterThanEqual(1), () => {
      drag.element(0).assign(vec4(pointer, second)); selection.element(0).y.assign(uint(3));
    });
  })().compute(1, [1]).setName("ForceBeginPinch");
  // Each step from the last finger pair: zoom by the screen distance ratio, twist by the world-space finger
  // angle about the camera axis, and pan by the midpoint, all about the midpoint ray at the graph's depth.
  const pinchMove = Fn(() => {
    If(selection.element(0).y.equal(uint(3)).and(pointer.sub(second).length().greaterThanEqual(1)), () => {
      const a = drag.element(0).xy, b = drag.element(0).zw;
      const before = ray(a.add(b).mul(0.5)), after = ray(pointer.add(second).mul(0.5));
      const was = ray(b).origin.sub(ray(a).origin).toVar(), now = ray(second).origin.sub(ray().origin).toVar();
      const toward = before.direction.normalize().negate().toVar(), current = view.element(0);
      const scale = current.x.mul(pointer.sub(second).length().div(b.sub(a).length())).clamp(0.25, 8).toVar();
      const half = atan(toward.dot(was.cross(now)), was.dot(now)).mul(0.5);
      const turn = vec4(toward.mul(half.sin()), half.cos()).toVar();
      const t = current.yzw.toVar();
      if (depth) {
        // In perspective a pinch dollies: the pivot comes k times closer instead of the view scaling.
        const pivot = pivot3(before), grow = pointer.sub(second).length().div(b.sub(a).length());
        const closer = select(perspective.greaterThan(0.5), pivot.sub(before.origin).div(grow).add(before.origin), pivot).toVar();
        const kept = select(perspective.greaterThan(0.5), current.x, scale).toVar(), forward = before.direction.normalize();
        // The pivot lands on the new midpoint ray at its own depth, so what is between the fingers stays there.
        const anchor = after.origin.add(after.direction.mul(closer.sub(after.origin).dot(forward).div(after.direction.dot(forward))));
        view.element(0).assign(vec4(kept, anchor.add(forceRotate(turn, t.sub(pivot).mul(kept.div(current.x)))).clamp(-10000, 10000)));
      } else {
        const pivot = pivotOn(before), anchor = pivot.add(after.origin.sub(before.origin));
        view.element(0).assign(vec4(scale, anchor.add(forceRotate(turn, t.sub(pivot).mul(scale.div(current.x)))).clamp(-10000, 10000)));
      }
      view.element(1).assign(forceCompose(turn, view.element(1)).normalize());
      drag.element(0).assign(vec4(pointer, second));
    });
  })().compute(1, [1]).setName("ForceMovePinch");
  const end = Fn(() => { selection.element(0).y.assign(uint(0)); })().compute(1, [1]).setName("ForceEndDrag");
  const resetView = Fn(() => { view.element(0).assign(vec4(1, 0, 0, 0)); view.element(1).assign(vec4(0, 0, 0, 1)); })()
    .compute(1, [1]).setName("ForceResetView");
  let configured = false, disposed = false;
  function alive() { if (disposed || state.disposed) throw new Error("GPU force interaction is disposed"); }
  function point(x: number, y: number) {
    alive(); if (!configured) throw new Error("GPU interaction viewport is not configured");
    if (![x, y].every((v) => Number.isFinite(v) && Math.abs(v) <= 1e6)) throw new RangeError("Invalid GPU interaction pointer");
    pointer.value.set(x, y);
  }
  function pair(x: number, y: number, x2: number, y2: number) {
    alive(); if (!configured) throw new Error("GPU interaction viewport is not configured");
    if (![x, y, x2, y2].every((v) => Number.isFinite(v) && Math.abs(v) <= 1e6)) throw new RangeError("Invalid GPU interaction pointers");
    pointer.value.set(x, y); second.value.set(x2, y2);
  }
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
      perspective.value = (camera as Camera & { isPerspectiveCamera?: boolean }).isPerspectiveCamera ? 1 : 0;
      size.value.set(width, height); configured = true;
    },
    pick(x: number, y: number) {
      point(x, y); state.renderer.compute(query);
    },
    begin(x: number, y: number) { point(x, y); state.renderer.compute([query, begin]); },
    move(x: number, y: number) { point(x, y); state.renderer.compute(move); },
    pan(x: number, y: number) { point(x, y); state.renderer.compute(pan); },
    pinchBegin(x: number, y: number, x2: number, y2: number) { pair(x, y, x2, y2); state.renderer.compute(pinchBegin); },
    pinchMove(x: number, y: number, x2: number, y2: number) { pair(x, y, x2, y2); state.renderer.compute(pinchMove); },
    end() { alive(); state.renderer.compute(end); },
    resetView() { alive(); state.renderer.compute(resetView); },
    clear() { alive(); state.renderer.compute(clear); },
    dispose() {
      if (disposed) return; disposed = true;
      const errors: unknown[] = [];
      for (const resource of [query, clear, begin, move, pan, pinchBegin, pinchMove, end, resetView, resources]) { try { resource.dispose(); } catch (error) { errors.push(error); } }
      if (errors.length) throw new AggregateError(errors, "GPU interaction release failed");
    },
  };
}
export type ForceInteraction = ReturnType<typeof createForceInteraction>;
