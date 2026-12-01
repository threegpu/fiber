import { select, selection } from "d3-selection";
import "d3-transition";
import { describe, expect, it, vi } from "vitest";
import { inputStub } from "../../fiber/test/input-stub";
import { GpuDocument } from "./gpu-document";
import { bindRootInput } from "./gpu-events";
import { cameraIdentity, cameraOpen, interpolateCamera, type Camera } from "./camera";
import { classifyTwoPointer, orbit, type OrbitEvent } from "./orbit";

type Point = [number, number];
const polar = (degrees: number, radius = 100): Point => [radius * Math.cos(degrees * Math.PI / 180), radius * Math.sin(degrees * Math.PI / 180)];
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function fixture(behavior = orbit()) {
  const root = new GpuDocument().documentElement, svg = select(root as unknown as Element).datum(42);
  const events: OrbitEvent[] = [];
  behavior.on("start.test orbit.test end.test", function(e, d) { expect(this).toBe(root); expect(d).toBe(42); events.push(e); });
  svg.call(behavior);
  const send = (type: string, id: number, x = 0, y = 0, extra = {}) => {
    const e = Object.assign(new Event(type, { cancelable: true }), { pointerId: id, pointerType: "touch", clientX: x, clientY: y, button: 0, ctrlKey: false, ...extra });
    root.dispatchEvent(e); return e;
  };
  const pair = () => { send("pointerdown", 1, 0, 0); send("pointerdown", 2, 400, 0); };
  const drag = (dx: number, dy: number) => { send("pointermove", 1, dx, dy); send("pointermove", 2, 400 + dx, dy); };
  return { root, svg, behavior, events, send, pair, drag };
}

describe("two-pointer classification", () => {
  it.each([[9.9, "none"], [10, "drag"]] as const)("midpoint distance %s", (x, kind) => {
    expect(classifyTwoPointer([0, 0], [100, 0], [x, 0], [100 + x, 0])).toBe(kind);
  });
  it.each([[4.9, "none"], [5, "twist"]] as const)("angle %s", (angle, kind) => {
    expect(classifyTwoPointer([0, 0], [100, 0], [0, 0], polar(angle))).toBe(kind);
  });
  it.each([[1.079, "none"], [1.08, "pinch"], [.921, "none"], [.92, "pinch"]] as const)("distance ratio %s", (ratio, kind) => {
    expect(classifyTwoPointer([0, 0], [100, 0], [0, 0], [100 * ratio, 0])).toBe(kind);
  });
  it("prioritizes pinch, then twist, and wraps the finger angle", () => {
    expect(classifyTwoPointer([0, 0], [100, 0], [20, 20], [20, 140])).toBe("pinch");
    expect(classifyTwoPointer([0, 0], [100, 0], [20, 20], [20, 120])).toBe("twist");
    expect(classifyTwoPointer([0, 0], polar(179), [0, 0], polar(-179))).toBe("none");
  });
});

describe("camera interpolation", () => {
  it("interpolates angles without wrapping and interpolates both pivots", () => {
    const a: Camera = { rx: 10, ry: -20, rz: 350, fov: 40, pivot: [0, 10, 20] };
    const b: Camera = { rx: 30, ry: 20, rz: 10, fov: 80, pivot: [20, 30, 40] }, f = interpolateCamera(a, b);
    expect(f(0)).toEqual(a); expect(f(1)).toEqual(b);
    expect(f(.5)).toEqual({ rx: 20, ry: 0, rz: 180, fov: 60, pivot: [10, 20, 30] });
    expect(interpolateCamera(cameraIdentity, cameraIdentity)(.5)).toEqual(cameraIdentity);
  });
  it.each([true, false])("preserves exact endpoints with one null pivot: %s", (forward) => {
    const array: Camera = { ...cameraIdentity, pivot: [10, 20, 30] };
    const a = forward ? cameraIdentity : array, b = forward ? array : cameraIdentity, f = interpolateCamera(a, b);
    expect(f(0)).toEqual(a); expect(f(1)).toEqual(b); expect(f(.5).pivot).toEqual(b.pivot);
  });
});

describe("orbit", () => {
  it("installs only root pointer/context listeners and rejects a child", () => {
    const f = fixture(), child = f.root.ownerDocument.createElement("g"); f.root.appendChild(child);
    expect(() => select(child as unknown as Element).call(orbit())).toThrow(/root/i);
    const fake = { ownerDocument: { documentElement: null as unknown } }; fake.ownerDocument.documentElement = fake;
    expect(() => select(fake as unknown as Element).call(orbit())).toThrow(/GPU document root/);
    for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel", "contextmenu"]) expect(f.svg.on(`${type}.orbit`)).toBeTypeOf("function");
    for (const type of ["wheel", "dblclick", "keydown"]) expect(f.svg.on(`${type}.orbit`)).toBeUndefined();
    expect(f.send("contextmenu", 1).defaultPrevented).toBe(true);
  });
  it.each([[0, -20, "rx", 5], [20, 0, "ry", 5]] as const)("locks drag to %s,%s", (dx, dy, axis, value) => {
    const f = fixture(); f.pair(); f.drag(dx, dy);
    expect(f.root.__camera).toEqual({ ...cameraIdentity, [axis]: value });
    f.drag(dx + 40, dy - 40); expect(f.root.__camera?.[axis === "rx" ? "ry" : "rx"]).toBe(0);
    f.send("pointerup", 1); expect(f.events.map((e) => e.type)).toEqual(["start", "orbit", "orbit", "orbit", "orbit", "end"]);
    for (const e of f.events) { expect(e.target).toBe(f.behavior); expect(e.sourceEvent).toBeInstanceOf(Event); expect(e.camera.open).toBeCloseTo(cameraOpen(e.camera)); }
  });
  it("twists only rz and keeps the class after large translation", () => {
    const f = fixture(); f.pair(); const p = polar(10, 400); f.send("pointermove", 2, ...p);
    expect(f.root.__camera?.rz).toBeCloseTo(10); expect(f.root.__camera?.rx).toBe(0); expect(f.root.__camera?.ry).toBe(0);
    f.send("pointermove", 2, 0, 800); expect(f.root.__camera?.rz).toBeCloseTo(90); expect(f.root.__camera?.ry).toBe(0);
  });
  it("leaves a locked pinch camera unchanged", () => {
    const f = fixture(); f.pair(); f.send("pointermove", 2, 440, 0); f.send("pointermove", 2, 0, 800); f.send("pointerup", 2);
    expect(f.root.__camera).toBeUndefined(); expect(f.events).toEqual([]);
    // The same fingers then orbit, so the pinch, not absent touch handling, held the camera.
    f.pair(); f.drag(0, -20); expect(f.root.__camera?.rx).toBe(5);
  });
  it("accumulates a twist past 180 degrees without a 360-degree jump", () => {
    const f = fixture(); f.pair();
    for (const degrees of [10, 90, 170, 190, 260]) f.send("pointermove", 2, ...polar(degrees, 400));
    expect(f.root.__camera?.rz).toBeCloseTo(260);
  });
  it("clamps tilt, ignores a third finger, and resets on cancel", () => {
    const f = fixture(); f.pair(); f.send("pointerdown", 3, 200, 200); f.send("pointermove", 3, 900, 900); expect(f.events).toEqual([]);
    f.drag(0, -20); f.drag(0, -1000); expect(f.root.__camera?.rx).toBe(85);
    f.drag(0, 1000); expect(f.root.__camera?.rx).toBe(-85);
    f.send("pointercancel", 1); expect(f.events.at(-1)?.type).toBe("end");
    const count = f.events.length; f.send("pointermove", 2, 450, 0); expect(f.events).toHaveLength(count);
    f.send("pointerdown", 4, 850, 0); f.send("pointermove", 2, 470, 0); f.send("pointermove", 4, 870, 0);
    expect(f.root.__camera?.ry).toBe(5); expect(f.events.filter((e) => e.type === "start")).toHaveLength(2);
    f.send("pointercancel", 4); expect(f.events.at(-1)?.type).toBe("end");
  });
  it.each([{ button: 2 }, { ctrlKey: true }])("orbits with a mouse %j", (extra) => {
    const f = fixture(), mouse = { pointerType: "mouse", ...extra }; f.send("pointerdown", 7, 10, 20, mouse);
    expect(f.events).toEqual([]); f.send("pointermove", 8, 30, 0, mouse); expect(f.events).toEqual([]);
    f.send("pointermove", 7, 30, 0, mouse); expect(f.root.__camera).toEqual({ ...cameraIdentity, rx: 5, ry: 5 });
    f.send("pointercancel", 7, 30, 0, mouse); expect(f.events.map((e) => e.type)).toEqual(["start", "orbit", "end"]);
  });
  it("ends a mouse drag released outside the canvas on its next buttonless move", () => {
    const f = fixture(), mouse = { pointerType: "mouse", button: 2 };
    f.send("pointerdown", 7, 10, 20, { ...mouse, buttons: 2 }); f.send("pointermove", 7, 30, 0, { ...mouse, buttons: 2 });
    const held = f.root.__camera; f.send("pointermove", 7, 90, 90, { ...mouse, buttons: 0 });
    expect(f.root.__camera).toEqual(held); expect(f.events.map((e) => e.type)).toEqual(["start", "orbit", "end"]);
    f.send("pointermove", 7, 200, 200, { ...mouse, buttons: 0 }); expect(f.root.__camera).toEqual(held);
    f.pair(); f.drag(20, 0); expect(f.root.__camera?.ry).toBe(held!.ry + 5);
  });
  it("supports stock filter/touchable accessors and passes this/event/datum", () => {
    const filter = vi.fn(function(this: unknown, e, d) { expect(this).toBe(f.root); expect(e.type).toBe("pointerdown"); expect(d).toBe(42); return true; });
    const behavior = orbit().filter(filter), f = fixture(behavior); expect(behavior.filter()).toBe(filter);
    f.pair(); expect(filter).toHaveBeenCalledTimes(2); f.drag(0, -20); expect(f.root.__camera?.rx).toBe(5);
    const blocked = fixture(orbit().filter(false)); blocked.pair(); blocked.drag(0, -20); expect(blocked.events).toEqual([]);
    const noTouch = fixture(orbit().touchable(false)); expect(noTouch.behavior.touchable().call(noTouch.root, 42)).toBe(false); noTouch.pair(); noTouch.drag(0, -20); expect(noTouch.events).toEqual([]);
    const left = fixture(); left.send("pointerdown", 1, 0, 0, { pointerType: "mouse" }); left.send("pointermove", 1, 20, 20, { pointerType: "mouse" }); expect(left.events).toEqual([]);
  });
  it("does not clamp turn or roll, and ends only gestures that started", () => {
    const f = fixture(); f.root.__camera = { ...cameraIdentity, ry: 720, rz: 720 };
    f.pair(); f.send("pointerup", 1); f.send("pointerup", 2); expect(f.events).toEqual([]);
    f.pair(); f.drag(20, 0); expect(f.root.__camera?.ry).toBe(725); f.send("pointerup", 1); f.send("pointerup", 2);
    f.pair(); f.send("pointermove", 2, ...polar(10, 400)); expect(f.root.__camera?.rz).toBeCloseTo(730);
    const handler = () => {}; expect(f.behavior.on("orbit.get", handler)).toBe(f.behavior); expect(f.behavior.on("orbit.get")).toBe(handler);
    f.behavior.on(".get", null); expect(f.behavior.on("orbit.get")).toBeUndefined();
  });
  it("sets a selection camera and emits the lifecycle with a function value", () => {
    const f = fixture(), target = { ...cameraIdentity, rx: 30 };
    f.svg.call(f.behavior.transform, function(d) { expect(this).toBe(f.root); expect(d).toBe(42); return target; });
    expect(f.root.__camera).toEqual(target); expect(f.events.map((e) => e.type)).toEqual(["start", "orbit", "end"]);
    expect(f.events.at(-1)?.camera.open).toBeCloseTo(1);
    expect(() => f.svg.call(f.behavior.transform, { ...target, rx: NaN })).toThrow(/finite/);
  });
  it("interpolates a transition and emits end at its exact target", async () => {
    const f = fixture(), target = { ...cameraIdentity, rx: 40, ry: 20 }, transition = f.svg.transition().duration(100);
    transition.call(f.behavior.transform, target); const done = transition.end(); await wait(50);
    expect(f.root.__camera!.rx).toBeGreaterThan(0); expect(f.root.__camera!.rx).toBeLessThan(40);
    await done; expect(f.root.__camera).toEqual(target); expect(f.events[0].type).toBe("start"); expect(f.events.at(-1)?.type).toBe("end");
  });
  it("snaps through intermediate orbit events and a new gesture interrupts it", async () => {
    const f = fixture(orbit().snap(true)); expect(f.behavior.snap()).toBe(true); f.pair(); f.drag(0, -20); f.send("pointerup", 1); f.send("pointerup", 2);
    await wait(80); const rx = f.root.__camera!.rx; expect(rx).toBeGreaterThan(0); expect(rx).toBeLessThan(5);
    f.send("pointerdown", 5, 0, 0, { pointerType: "mouse", button: 2 }); f.send("pointermove", 5, 20, 0, { pointerType: "mouse" });
    const held = f.root.__camera; await wait(280); expect(f.root.__camera).toEqual(held);
    f.send("pointerup", 5, 20, 0, { pointerType: "mouse" }); await wait(320); expect(f.root.__camera).toEqual(cameraIdentity);
    expect(f.events.some((e) => e.type === "orbit" && e.camera.rx > 0 && e.camera.rx < 5)).toBe(true);
  });
  it("lets a gesture interrupt an unnamed orbit.transform transition, as zoom does", async () => {
    const f = fixture(), target = { ...cameraIdentity, rx: 40 };
    f.svg.transition().duration(200).call(f.behavior.transform, target); await wait(50);
    f.pair(); f.drag(20, 0); const held = f.root.__camera!; expect(held.ry).toBe(5);
    await wait(250); expect(f.root.__camera).toEqual(held);
    const count = (type: string) => f.events.filter((e) => e.type === type).length;
    f.send("pointerup", 1); expect(count("start")).toBe(2); expect(count("end")).toBe(2);
  });
  it("snaps immediately when transition is not installed", () => {
    const proto = selection.prototype, transition = proto.transition; Reflect.deleteProperty(proto, "transition");
    try { const f = fixture(orbit().snap(true)); f.pair(); f.drag(0, -20); f.send("pointerup", 1); expect(f.root.__camera).toEqual(cameraIdentity); }
    finally { proto.transition = transition; }
  });
  it.each([true, false])("sets touch-action before binding = %s and restores it", (before) => {
    const root = new GpuDocument().documentElement, input = inputStub(); Object.assign(input.style, { touchAction: "pan-y" });
    const install = () => select(root as unknown as Element).call(orbit());
    if (before) install(); const unbind = bindRootInput(root, input, 100, 80, () => undefined); if (!before) install();
    expect(input.style).toEqual({ touchAction: "none" }); unbind(); expect(input.style).toEqual({ touchAction: "pan-y" });
    root.ownerDocument.__touchAction = "auto"; expect(input.style).toEqual({ touchAction: "pan-y" });
  });
});

// An input can outlive one overlay, and several documents can share one Canvas.
describe("orbit input ownership", () => {
  it.each([0, 1])("keeps touch-action until the last orbit unbinds, removing %s first", (first) => {
    const input = inputStub(); Object.assign(input.style, { touchAction: "pan-y" });
    const stops = [0, 1].map(() => { const f = fixture(); return bindRootInput(f.root, input, 100, 80, () => undefined); });
    stops[first](); expect(input.style).toEqual({ touchAction: "none" });
    stops[1 - first](); expect(input.style).toEqual({ touchAction: "pan-y" });
  });
  it("restores the replaced input without changing the current binding", () => {
    const f = fixture(), a = inputStub(), b = inputStub(); Object.assign(a.style, { touchAction: "pan-y" }); Object.assign(b.style, { touchAction: "pan-x" });
    const stopA = bindRootInput(f.root, a, 100, 80, () => undefined), stopB = bindRootInput(f.root, b, 100, 80, () => undefined);
    stopA(); expect(a.style).toEqual({ touchAction: "pan-y" }); expect(b.style).toEqual({ touchAction: "none" }); expect(f.root.ownerDocument.__input).toBe(b);
    stopB(); expect(b.style).toEqual({ touchAction: "pan-x" });
  });
});
