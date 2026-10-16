import { afterEach, describe, expect, it } from "vitest";
import { GpuDocument, SVG_NAMESPACE } from "../../src/gpu-document";
import * as d3 from "d3";
// @ts-expect-error plain ESM scripts
import { runNotebook } from "./loader.mjs";
// @ts-expect-error plain ESM scripts
import { stubInvocations, stubUsage } from "./helper-stub-count.mjs";
// @ts-expect-error plain ESM scripts
import { NOTEBOOKS } from "./bundle.generated.mjs";
import { runNotebookFixture } from "../../../../apps/example/src/lib/d3-notebook-fixture";

const id = "@d3/color-legend";
const options = () => ({ document: new GpuDocument(), d3, files: new Map(), observe: ["chart"], timeoutMs: 1000 });
const dispose: Array<() => void> = [];
afterEach(() => { for (const fn of dispose.splice(0)) fn(); delete NOTEBOOKS.b3__test; });
function notebook(mode: "clean" | "catch" | "throw" | "timeout", capture: (runtime: any, define: any) => void = () => {}) {
  return (runtime: any, observer: any) => {
    const main = runtime.module();
    main.variable(observer("chart")).define("chart", ["d3"], async (bound: any) => {
      const { default: define } = await import("./helper-stub.mjs");
      capture(runtime, define);
      if (mode !== "clean") {
        try { runtime.module(define); } catch (error) { expect((error as Error).message).toBe(`helper not vendored: ${id}`); }
      }
      if (mode === "throw") throw new Error("chart failed after helper");
      if (mode === "timeout") return new Promise(() => {});
      return bound.create("svg").append("rect").attr("width", 10).attr("height", 10).node().parentNode;
    });
    return main;
  };
}

describe("per-runtime helper accounting and the real fixture scorer", () => {
  it("chart-only runs report zero uses", async () => {
    const run = await runNotebook({ ...options(), define: notebook("clean") }); dispose.push(run.dispose);
    expect(run.values.get("chart").querySelectorAll("rect")).toHaveLength(1);
    expect(run.stubUse).toBe(0); expect(run.stubUsage).toEqual([]);
  });
  it("a caught helper error with a rendered fallback SVG still fails the fixture scorer", async () => {
    const define = notebook("catch");
    const run = await runNotebook({ ...options(), define }); dispose.push(run.dispose);
    expect(run.errors.size).toBe(0);
    expect(run.values.get("chart").querySelectorAll("rect")).toHaveLength(1);
    expect(run.stubUse).toBe(1); expect(run.stubUsage).toEqual([id]);
    NOTEBOOKS.b3__test = { name: "@b3/test", glyphs: [], define, files: new Map() };
    const document = new GpuDocument(); const root = document.createElementNS(SVG_NAMESPACE, "svg");
    await expect(runNotebookFixture("notebook:b3__test", root, document)).rejects.toThrow(`notebook @b3/test: helper not vendored: ${id}`);
    expect(root.querySelectorAll("rect")).toHaveLength(1);
  });
  it("two runtimes keep separate counts including a late call after A was disposed and B finished", async () => {
    let a: any; let b: any; let captured: any;
    const runA = await runNotebook({ ...options(), define: notebook("catch", (runtime, define) => { a = runtime; captured = define; }) });
    runA.dispose();
    const runB = await runNotebook({ ...options(), define: notebook("clean", (runtime) => { b = runtime; }) }); dispose.push(runB.dispose);
    expect(a).toBeDefined(); expect(b).toBeDefined(); expect(a).not.toBe(b);
    expect(stubInvocations(a)).toBe(1); expect(stubInvocations(b)).toBe(0);
    expect(() => captured(a)).toThrow(`helper not vendored: ${id}`);
    expect(stubInvocations(a)).toBe(2); expect(stubInvocations(b)).toBe(0);
    expect(stubUsage(a)).toEqual([id, id]); expect(stubUsage(b)).toEqual([]);
    expect(runB.stubUse).toBe(0);
  });
  it("a throwing chart still reports its helper use", async () => {
    const run = await runNotebook({ ...options(), define: notebook("throw") }); dispose.push(run.dispose);
    expect(run.errors.get("chart").message).toBe("chart failed after helper");
    expect(run.stubUse).toBe(1); expect(run.stubUsage).toEqual([id]);
  });
  it("a timeout attaches helper use to the rejection", async () => {
    await expect(runNotebook({ ...options(), define: notebook("timeout"), timeoutMs: 50 })).rejects.toMatchObject({ message: expect.stringContaining("timed out"), stubUse: 1, stubUsage: [id] });
  });
  it("a synchronous define failure attaches helper use to the rejection", async () => {
    const { default: define } = await import("./helper-stub.mjs");
    await expect(runNotebook({ ...options(), define: (runtime: any) => define(runtime) })).rejects.toMatchObject({ message: `helper not vendored: ${id}`, stubUse: 1, stubUsage: [id] });
  });
  it("the scorer reports the helper on a synchronous failure too", async () => {
    const { default: define } = await import("./helper-stub.mjs");
    NOTEBOOKS.b3__test = { name: "@b3/test", glyphs: [], define, files: new Map() };
    const document = new GpuDocument(); const root = document.createElementNS(SVG_NAMESPACE, "svg");
    await expect(runNotebookFixture("notebook:b3__test", root, document)).rejects.toThrow(`notebook @b3/test: helper not vendored: ${id}`);
  });
});
