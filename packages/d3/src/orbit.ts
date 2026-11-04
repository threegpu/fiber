import { dispatch } from "d3-dispatch";
// Through d3, not d3-selection: the package re-exports d3, so orbit, the user's
// selection and d3's transition patch share d3's one copy.
import { select } from "d3";
import type { Selection } from "d3-selection";
import type { Transition } from "d3-transition";
import { cameraIdentity, cameraOpen, cameraTransform, interpolateCamera, type Camera } from "./camera";
import { GpuElement } from "./gpu-document";

type Point = [number, number];
type Kind = "none" | "pinch" | "twist" | "drag";
const midpoint = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const angle = (a: Point, b: Point) => Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI;
const wrap = (degrees: number) => ((degrees + 540) % 360) - 180;
const angleDelta = (a: Point, b: Point, c: Point, d: Point) => wrap(angle(c, d) - angle(a, b));
const distance = (a: Point, b: Point) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const clamp = (rx: number) => Math.max(-85, Math.min(85, rx));

/** Classify once, in canvas CSS pixels: pinch takes priority over twist and drag. */
export function classifyTwoPointer(a0: Point, b0: Point, a1: Point, b1: Point): Kind {
  const d0 = distance(a0, b0), d1 = distance(a1, b1);
  // Compare distances directly so exact 8% contraction survives floating-point division.
  if (d0 ? d1 >= d0 * 1.08 || d1 <= d0 * .92 : d1 > 0) return "pinch";
  if (Math.abs(angleDelta(a0, b0, a1, b1)) >= 5) return "twist";
  return distance(midpoint(a0, b0), midpoint(a1, b1)) >= 10 ? "drag" : "none";
}

type OrbitSelection = Selection<any, any, any, any>;
type OrbitTransition = Transition<any, any, any, any>;
type Filter = (this: GpuElement, event: PointerEvent, datum: any) => boolean;
type Touchable = (this: GpuElement, datum: any) => boolean;
export type OrbitEvent = { type: "start" | "orbit" | "end"; target: OrbitBehavior; sourceEvent: Event | null; camera: Camera & { open: number } };
type Listener = (this: GpuElement, event: OrbitEvent, datum: any) => void;
export interface OrbitBehavior {
  (selection: OrbitSelection): void;
  transform(collection: OrbitSelection | OrbitTransition, camera: Camera | ((this: GpuElement, datum: any, index: number, group: any) => Camera), sourceEvent?: Event | null): void;
  filter(): Filter;
  filter(value: boolean | Filter): OrbitBehavior;
  touchable(): Touchable;
  touchable(value: boolean | Touchable): OrbitBehavior;
  snap(): boolean;
  snap(value: boolean): OrbitBehavior;
  on(typenames: string): Listener | undefined;
  on(typenames: string, listener: Listener | null): OrbitBehavior;
}
function rootNode(value: unknown): GpuElement {
  if (!(value instanceof GpuElement) || value !== value.ownerDocument.documentElement) throw new Error("orbit requires a GPU document root");
  return value;
}
const rootSelection = (root: GpuElement) => select(root as unknown as Element);
// As d3-zoom, a gesture interrupts the root's unnamed transition (where users call
// orbit.transform) as well as the snap.
const interrupt = (root: GpuElement) => { const selection = rootSelection(root); selection.interrupt?.(); selection.interrupt?.("orbit"); };

/** Orbit the root camera. Slice 1 has no gesture arbiter: orbit does not withhold
 * two-finger events from stock d3.zoom on the same root. Slice 2 routes them. */
export function orbit(): OrbitBehavior {
  let filter: Filter = (e) => e.pointerType !== "mouse" || e.button === 2 || e.ctrlKey;
  let touchable: Touchable = () => true, snap = false;
  const listeners = dispatch<GpuElement, Record<string, [OrbitEvent, any]>>("start", "orbit", "end");
  const emit = (root: GpuElement, type: OrbitEvent["type"], sourceEvent: Event | null = null) => {
    const camera = cameraTransform(root);
    listeners.call(type, root, { type, target: behavior, sourceEvent, camera: { ...camera, open: cameraOpen(camera) } }, rootSelection(root).datum());
  };
  const write = (root: GpuElement, camera: Camera, source: Event | null) => { root.__camera = camera; emit(root, "orbit", source); };
  const behavior = ((selection: OrbitSelection) => {
    selection.each(function() {
      const root = rootNode(this), touches = new Map<number, Point>();
      root.ownerDocument.__touchAction = "none";
      let origin: [Point, Point] | undefined, camera = cameraTransform(root), kind: Kind = "none", tilt = false, started = false;
      // Twist accumulates per move, so a turn past 180 degrees does not wrap.
      let turned = 0, last = 0;
      let mouse: { id: number; point: Point } | undefined;
      const begin = (event: Event) => { if (!started) { interrupt(root); started = true; emit(root, "start", event); } };
      const down = (event: PointerEvent, datum: any) => {
        if (!filter.call(root, event, datum)) return;
        const point: Point = [event.clientX, event.clientY];
        if (event.pointerType === "touch") {
          if (!touchable.call(root, datum) || mouse || touches.size === 2 || touches.has(event.pointerId)) return;
          interrupt(root);
          touches.set(event.pointerId, point);
          if (touches.size === 2) { origin = [...touches.values()] as [Point, Point]; camera = cameraTransform(root); kind = "none"; turned = 0; last = angle(...origin); }
        } else if (event.pointerType === "mouse" && !mouse && !touches.size) {
          interrupt(root); mouse = { id: event.pointerId, point }; camera = cameraTransform(root);
        }
      };
      const move = (event: PointerEvent) => {
        const point: Point = [event.clientX, event.clientY];
        if (mouse?.id === event.pointerId) {
          // Without capture, a release outside the canvas arrives as a buttonless move.
          if (event.buttons === 0) return up(event);
          begin(event);
          write(root, { ...camera, rx: clamp(camera.rx - .25 * (point[1] - mouse.point[1])), ry: camera.ry + .25 * (point[0] - mouse.point[0]) }, event);
          return;
        }
        if (!touches.has(event.pointerId)) return;
        touches.set(event.pointerId, point); if (!origin || touches.size !== 2) return;
        const [a, b] = [...touches.values()], [a0, b0] = origin, p0 = midpoint(a0, b0), p = midpoint(a, b);
        const dx = p[0] - p0[0], dy = p[1] - p0[1], now = angle(a, b);
        turned += wrap(now - last); last = now;
        if (kind === "none") { kind = classifyTwoPointer(a0, b0, a, b); tilt = Math.abs(dy) >= Math.abs(dx); }
        if (kind === "none" || kind === "pinch") return;
        begin(event);
        write(root, kind === "twist" ? { ...camera, rz: camera.rz + turned }
          : tilt ? { ...camera, rx: clamp(camera.rx - .25 * dy) } : { ...camera, ry: camera.ry + .25 * dx }, event);
      };
      const up = (event: PointerEvent) => {
        if (mouse?.id === event.pointerId) mouse = undefined;
        else if (!touches.delete(event.pointerId)) return;
        origin = undefined; kind = "none";
        if (!started) return;
        started = false; emit(root, "end", event);
        if (snap) {
          const selection = rootSelection(root);
          behavior.transform(selection.transition ? selection.transition("orbit").duration(250) : selection, cameraIdentity, event);
        }
      };
      rootSelection(root).on("pointerdown.orbit", down).on("pointermove.orbit", move)
        .on("pointerup.orbit pointercancel.orbit", up).on("contextmenu.orbit", (event: Event) => event.preventDefault());
    });
  }) as OrbitBehavior;
  behavior.transform = (collection, value, source = null) => {
    const selection = collection.selection();
    selection.each(function() { rootNode(this); });
    if (collection !== selection) {
      (collection as OrbitTransition).on("start.orbit", function() { emit(rootNode(this), "start", source); })
        .on("end.orbit interrupt.orbit", function() { emit(rootNode(this), "end", source); })
        .tween("orbit", function(d, i, group) {
          const root = rootNode(this), target = typeof value === "function" ? value.call(root, d, i, group) : value;
          const interpolate = interpolateCamera(cameraTransform(root), target);
          return (t) => write(root, interpolate(t), source);
        });
    } else selection.each(function(d, i, group) {
      const root = rootNode(this); interrupt(root); emit(root, "start", source);
      write(root, typeof value === "function" ? value.call(root, d, i, group) : value, source); emit(root, "end", source);
    });
  };
  behavior.filter = function(value?: boolean | Filter) {
    if (!arguments.length) return filter;
    filter = typeof value === "function" ? value : () => !!value; return behavior;
  } as OrbitBehavior["filter"];
  behavior.touchable = function(value?: boolean | Touchable) {
    if (!arguments.length) return touchable;
    touchable = typeof value === "function" ? value : () => !!value; return behavior;
  } as OrbitBehavior["touchable"];
  behavior.snap = function(value?: boolean) { if (!arguments.length) return snap; snap = !!value; return behavior; } as OrbitBehavior["snap"];
  behavior.on = function(typenames: string, listener?: Listener | null) {
    if (arguments.length < 2) return listeners.on(typenames);
    listeners.on(typenames, listener ?? null); return behavior;
  } as OrbitBehavior["on"];
  return behavior;
}
