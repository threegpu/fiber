import { describe, expect, it } from "vitest";
import { createForceInput, type ForceInputPort } from "./input";

function fixture() {
  const calls: unknown[][] = [];
  const port = Object.fromEntries(["begin", "move", "pan", "pinchBegin", "pinchMove", "end", "clear"]
    .map((name) => [name, (...args: number[]) => { calls.push([name, ...args]); }])) as unknown as ForceInputPort;
  const input = createForceInput(port), g = input.generation;
  return { input, g, calls };
}

describe("bounded raw force input", () => {
  it("begins, moves and ends one canvas contact exactly once", () => {
    const { input: i, g, calls } = fixture();
    i.down(g, 7, 10, 20, true); i.down(g, 7, 99, 99, true);
    i.move(g, 7, 30, 40); i.up(g, 7); i.up(g, 7); i.move(g, 7, 1, 2);
    expect(calls).toEqual([["begin", 10, 20], ["move", 30, 40], ["end"]]);
  });
  it.each([7, 9])("ends before pinch, follows stable IDs and returns to pan when %s lifts", (lift) => {
    const { input: i, g, calls } = fixture();
    i.down(g, 7, 10, 20, true); i.down(g, 9, 50, 60, true);
    i.move(g, 9, 70, 80); i.move(g, 7, 11, 22); i.up(g, lift);
    const survivor = lift === 7 ? 9 : 7, point = lift === 7 ? [70, 80] : [11, 22];
    i.move(g, survivor, 90, 100); i.up(g, survivor);
    expect(calls).toEqual([["begin", 10, 20], ["end"], ["pinchBegin", 10, 20, 50, 60],
      ["pinchMove", 10, 20, 70, 80], ["pinchMove", 11, 22, 70, 80], ["end"], ["pan", ...point],
      ["move", 90, 100], ["end"]]);
  });
  it("ignores a third finger throughout its lifetime", () => {
    const { input: i, g, calls } = fixture();
    i.down(g, 1, 1, 2, true); i.down(g, 2, 3, 4, true);
    i.down(g, 3, 5, 6, true); i.move(g, 3, 7, 8); i.up(g, 1); i.move(g, 3, 9, 10); i.up(g, 3); i.up(g, 2);
    expect(calls).toEqual([["begin", 1, 2], ["end"], ["pinchBegin", 1, 2, 3, 4], ["end"], ["pan", 3, 4], ["end"]]);
  });
  it("never admits a contact that began on the panel when it crosses the canvas", () => {
    const { input: i, g, calls } = fixture();
    i.down(g, 1, 1, 2, false); i.move(g, 1, 3, 4); i.up(g, 1);
    i.down(g, 2, 10, 20, true); i.down(g, 3, 30, 40, false); i.move(g, 3, 50, 60); i.up(g, 3); i.up(g, 2);
    expect(calls).toEqual([["begin", 10, 20], ["end"]]);
  });
  it.each([1, 2])("cancel ends and clears a %s-contact gesture once", (count) => {
    const { input: i, g, calls } = fixture();
    i.down(g, 1, 1, 2, true); if (count === 2) i.down(g, 2, 3, 4, true);
    calls.length = 0; i.cancel(); i.cancel(); i.move(g, 1, 5, 6); i.up(g, 1);
    expect(calls).toEqual([["end"], ["clear"]]);
  });
  it("background cancels, suppresses all commands and resumes with no stale contacts", () => {
    const { input: i, g, calls } = fixture();
    i.down(g, 1, 1, 2, true); i.setForeground(false);
    i.down(g, 2, 3, 4, true); i.move(g, 1, 5, 6); i.up(g, 1); i.cancel();
    i.setForeground(true); i.move(g, 1, 7, 8); i.up(g, 1); i.down(i.generation, 3, 9, 10, true);
    expect(calls).toEqual([["begin", 1, 2], ["end"], ["clear"], ["begin", 9, 10]]);
  });
  it("reset rejects old-generation events including down, and dispose rejects everything", () => {
    const { input: i, g, calls } = fixture();
    i.down(g, 1, 1, 2, true); i.reset();
    i.down(g, 2, 3, 4, true); i.move(g, 1, 5, 6); i.up(g, 1);
    i.down(i.generation, 2, 7, 8, true); i.dispose(); i.dispose();
    i.down(i.generation, 3, 9, 10, true); i.move(i.generation, 2, 1, 2); i.cancel(); i.setForeground(true);
    expect(calls).toEqual([["begin", 1, 2], ["end"], ["clear"], ["begin", 7, 8], ["end"], ["clear"]]);
  });
  it("can drop a lost-device generation without dispatching cleanup", () => {
    const { input: i, g, calls } = fixture();
    i.down(g, 1, 1, 2, true); calls.length = 0; i.dispose(false); i.cancel(); i.up(g, 1);
    expect(calls).toEqual([]);
  });
  it.each([NaN, Infinity, -Infinity, 1e6 + 1, -1e6 - 1])("rejects invalid coordinate %s before the port", (bad) => {
    const { input: i, g, calls } = fixture();
    i.down(g, 1, bad, 0, true); i.down(g, 1, 0, bad, true);
    i.down(g, 2, 3, 4, true); i.move(g, 2, bad, 0); i.move(g, 2, 0, bad); i.up(g, 2);
    expect(calls).toEqual([["begin", 3, 4], ["end"]]);
  });
});
