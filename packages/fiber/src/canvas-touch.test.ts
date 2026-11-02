import { describe, expect, expectTypeOf, it, vi } from "vitest";
import type { CanvasOverlayInput } from "./index";
import type { CanvasShim } from "./canvas-shim";
import { createCanvasTouchHandlers } from "./canvas-touch";

const touch = (identifier: number, locationX = 1, locationY = 2, pageX = 11, pageY = 12) => ({ identifier, locationX, locationY, pageX, pageY });
function event(changedTouches?: ReturnType<typeof touch>[]) {
  return { persist: vi.fn(), nativeEvent: { ...touch(99), ...(changedTouches === undefined ? {} : { changedTouches }) } };
}
function setup() {
  const dispatched: (Event & { pointerId: string | number; clientX: number; clientY: number; offsetX: number; offsetY: number; pointerType: string })[] = [];
  const handlers = createCanvasTouchHandlers((event) => dispatched.push(event as typeof dispatched[number]));
  return { handlers, dispatched };
}
describe("native Canvas touch bridge", () => {
  it("accepts both input surfaces without adapters", () => {
    expectTypeOf<HTMLCanvasElement>().toExtend<CanvasOverlayInput>();
    expectTypeOf<CanvasShim>().toExtend<CanvasOverlayInput>();
  });
  it("preserves React Native string identifiers", () => {
    const { handlers, dispatched } = setup();
    handlers.onPanResponderStart({ persist: vi.fn(), nativeEvent: { ...touch(99), changedTouches: [{ ...touch(7), identifier: "native-7" }] } });
    expect(dispatched).toHaveLength(1); expect(dispatched[0].pointerId).toBe("native-7");
  });
  it("dispatches every changed move with that finger's own coordinates", () => {
    const { handlers, dispatched } = setup(); const e = event([touch(7, 3, 4, 30, 40), touch(8, 5, 6, 50, 60)]);
    handlers.onPanResponderMove(e);
    expect(e.persist).toHaveBeenCalledOnce(); expect(dispatched).toHaveLength(2);
    expect(dispatched.map(({ type, pointerId, offsetX, offsetY, clientX, clientY, pointerType }) => ({ type, pointerId, offsetX, offsetY, clientX, clientY, pointerType }))).toEqual([
      { type: "pointermove", pointerId: 7, offsetX: 3, offsetY: 4, clientX: 30, clientY: 40, pointerType: "touch" },
      { type: "pointermove", pointerId: 8, offsetX: 5, offsetY: 6, clientX: 50, clientY: 60, pointerType: "touch" },
    ]);
    expect(dispatched[0]).not.toBe(dispatched[1]); expect(e.nativeEvent).not.toHaveProperty("type");
  });
  it.each([undefined, []])("falls back to one touch when changedTouches is %j", (changed) => {
    const { handlers, dispatched } = setup(); handlers.onPanResponderMove(event(changed));
    expect(dispatched).toHaveLength(1); expect(dispatched[0]).toMatchObject({ type: "pointermove", pointerId: 99, offsetX: 1, offsetY: 2, clientX: 11, clientY: 12 });
  });
  it.each(["onPanResponderTerminate", "onPanResponderReject"] as const)("%s cancels and releases capture for each active finger", (action) => {
    const { handlers, dispatched } = setup(); handlers.onPanResponderStart(event([touch(7), touch(8)]));
    handlers.onPanResponderMove(event([touch(8, 5, 6, 50, 60)])); dispatched.length = 0;
    handlers[action](event([]));
    expect(dispatched.map((e) => [e.type, e.pointerId])).toEqual([["pointercancel", 7], ["lostpointercapture", 7], ["pointercancel", 8], ["lostpointercapture", 8]]);
    expect(dispatched[2]).toMatchObject({ offsetX: 5, offsetY: 6, clientX: 50, clientY: 60 });
    dispatched.length = 0; handlers[action](event([])); expect(dispatched.map((e) => e.type)).toEqual(["lostpointercapture"]);
  });
  it("ends each changed finger and never cancels a finger already up", () => {
    const { handlers, dispatched } = setup(); handlers.onPanResponderStart(event([touch(7), touch(8)])); dispatched.length = 0;
    handlers.onPanResponderEnd(event([touch(7)]), { dx: 30, dy: 0 });
    expect(dispatched.map((e) => [e.type, e.pointerId])).toEqual([["pointerup", 7]]);
    dispatched.length = 0; handlers.onPanResponderTerminate(event([]));
    expect(dispatched.map((e) => [e.type, e.pointerId])).toEqual([["pointercancel", 8], ["lostpointercapture", 8]]);
  });
  it("dispatches both downs and ups but keeps click and leave single", () => {
    const { handlers, dispatched } = setup(); const e = event([touch(7), touch(8)]);
    handlers.onPanResponderStart(e); expect(dispatched.map((e) => [e.type, e.pointerId])).toEqual([["pointerdown", 7], ["pointerdown", 8]]);
    dispatched.length = 0; handlers.onPanResponderEnd(e, { dx: 0, dy: 0 }); handlers.onPanResponderRelease(e);
    expect(dispatched.map((e) => e.type)).toEqual(["pointerup", "pointerup", "click", "pointerleave"]);
    expect(dispatched[0].type).toBe("pointerup"); expect(handlers.onPanResponderTerminationRequest()).toBe(true);
  });
});
