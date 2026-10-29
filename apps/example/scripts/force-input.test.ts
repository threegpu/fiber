import assert from "node:assert/strict";
import { test } from "node:test";
import { createForceInput, type ForceInputPort } from "../../../packages/d3/src/force-gpu/input";
import { attachForceWebInput, createForceNativeInput } from "../src/lib/force-input";

function fixture() {
  const calls: unknown[][] = [];
  const port = Object.fromEntries(["begin", "move", "pan", "pinchBegin", "pinchMove", "end", "clear"]
    .map((n) => [n, (...args: number[]) => calls.push([n, ...args])])) as unknown as ForceInputPort;
  const input = createForceInput(port); let frames = 0;
  const request = () => { frames++; };
  return { calls, input, request, frames: () => frames };
}
test("native forwards local logical coordinates and uses IDs despite touch array reordering", () => {
  const f = fixture(), adapter = createForceNativeInput(f.input, f.request);
  const a = { identifier: 8, locationX: 10, locationY: 20 }, b = { identifier: 4, locationX: 50, locationY: 60 };
  adapter.start([a], () => true); adapter.start([b], () => true);
  adapter.move([{ ...b, locationX: 70 }, { ...a, locationY: 30 }]); adapter.end([b]); adapter.end([a]);
  assert.deepEqual(f.calls, [["begin", 10, 20], ["end"], ["pinchBegin", 10, 20, 50, 60],
    ["pinchMove", 10, 20, 70, 60], ["pinchMove", 10, 30, 70, 60], ["end"], ["pan", 10, 30], ["end"]]);
  assert.ok(f.frames() > 0);
});
test("native excludes panel-origin contacts even while the canvas owns the responder", () => {
  const f = fixture(), adapter = createForceNativeInput(f.input, f.request);
  const a = { identifier: 1, locationX: 10, locationY: 20 }, panel = { identifier: 2, locationX: 30, locationY: 40 };
  adapter.start([a], () => true); adapter.start([panel], () => false); adapter.move([panel]); adapter.end([panel]); adapter.end([a]);
  assert.deepEqual(f.calls, [["begin", 10, 20], ["end"]]);
});
test("native cancel drops captured contacts before a new generation", () => {
  const f = fixture(), adapter = createForceNativeInput(f.input, f.request);
  const a = { identifier: 1, locationX: 10, locationY: 20 };
  adapter.start([a], () => true); adapter.cancel(); adapter.move([a]); adapter.end([a]);
  assert.deepEqual(f.calls, [["begin", 10, 20], ["end"], ["clear"]]);
});
test("native numeric-string IDs preserve identity and handoff uses the survivor's final local coordinates", () => {
  const f = fixture(), adapter = createForceNativeInput(f.input, f.request);
  const a = { identifier: "8", locationX: 10, locationY: 20 }, b = { identifier: "4", locationX: 50, locationY: 60 };
  adapter.start([a, b], () => true); f.calls.length = 0;
  adapter.end([b], [{ ...a, locationX: 12, locationY: 24 }]);
  assert.deepEqual(f.calls, [["pinchMove", 12, 24, 50, 60], ["end"], ["pan", 12, 24]]);
});
test("native responder release ends survivors React Native will no longer report", () => {
  const f = fixture(), adapter = createForceNativeInput(f.input, f.request);
  const a = { identifier: 0, locationX: 10, locationY: 20 }, b = { identifier: 1, locationX: 50, locationY: 60 };
  // Device trace: one pinch finger lifts, then RN fires onResponderEnd and onResponderRelease while the other is listed.
  for (let round = 0; round < 2; round++) {
    adapter.start([a], () => true); adapter.start([b], () => true);
    adapter.end([b], [a]); adapter.release([b], [a]);
  }
  assert.ok(!f.calls.some(([name]) => name === "clear"), "release must keep the selection");
  f.calls.length = 0; adapter.start([b], () => true);
  assert.deepEqual(f.calls, [["begin", 50, 60]]);
});
test("native disabled input drops new contacts and a third contact never changes the graph", () => {
  const f = fixture(); let enabled = false;
  const adapter = createForceNativeInput(f.input, f.request, () => enabled);
  const a = { identifier: 1, locationX: 10, locationY: 20 };
  adapter.start([a], () => true); assert.deepEqual(f.calls, []);
  enabled = true; adapter.start([a, { ...a, identifier: 2 }, { ...a, identifier: 3 }], () => true);
  f.calls.length = 0; adapter.move([{ ...a, identifier: 3 }]); adapter.end([{ ...a, identifier: 3 }]);
  assert.deepEqual(f.calls, []);
});
test("web captures canvas-origin contacts, offsets CSS pixels and removes every listener", () => {
  const f = fixture(), target = new EventTarget();
  const captured = new Set<number>();
  const canvas = Object.assign(target, { style: { touchAction: "pan-y" },
    getBoundingClientRect: () => ({ left: 100, top: 50 }),
    setPointerCapture: (id: number) => captured.add(id), hasPointerCapture: (id: number) => captured.has(id),
    releasePointerCapture: (id: number) => captured.delete(id) }) as unknown as HTMLCanvasElement;
  const send = (type: string, id = 1, x = 110, y = 70) => {
    const e = Object.assign(new Event(type, { cancelable: true }), { pointerId: id, clientX: x, clientY: y, button: 0 });
    target.dispatchEvent(e);
  };
  const detach = attachForceWebInput(canvas, f.input, f.request);
  assert.equal(canvas.style.touchAction, "none");
  send("pointerdown"); assert.ok(captured.has(1)); send("pointermove", 1, 130, 90); send("pointerup");
  assert.equal(captured.size, 0); send("lostpointercapture");
  assert.deepEqual(f.calls, [["begin", 10, 20], ["move", 30, 40], ["end"]]);
  send("pointerdown"); detach.cancel(); assert.equal(captured.size, 0);
  const cancelled = f.calls.length; send("pointermove"); send("pointerup"); assert.equal(f.calls.length, cancelled);
  detach(); const count = f.calls.length; send("pointerdown"); send("pointermove");
  assert.equal(f.calls.length, count); assert.equal(canvas.style.touchAction, "pan-y");
});
