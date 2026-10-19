import { afterEach, describe, expect, it, vi } from "vitest";
import { GpuDocument, SVG_NAMESPACE } from "../../src/gpu-document";
import * as d3 from "d3";
// @ts-expect-error plain ESM scripts
import { runNotebook } from "./loader.mjs";
// @ts-expect-error plain ESM scripts
import { stubInvocations, stubUsage } from "./helper-stub-count.mjs";
// @ts-expect-error plain ESM scripts
import defineStub from "./helper-stub.mjs";
// @ts-expect-error plain ESM scripts
import { NOTEBOOK_INDEX, loadNotebooks } from "./notebooks.generated.mjs";
const { NOTEBOOKS } = await loadNotebooks();
import { runNotebookFixture, publishNotebookResult, notebookFailure } from "../../../../apps/example/src/lib/d3-notebook-fixture";

const id = "@d3/color-legend";
const options = () => ({ document: new GpuDocument(), d3, files: new Map(), observe: ["chart"], timeoutMs: 1000 });
const dispose: Array<() => void> = [];
afterEach(() => { for (const fn of dispose.splice(0)) fn(); delete NOTEBOOKS.b3__test; delete NOTEBOOK_INDEX.b3__test; });
function notebook(call: (runtime: any) => void = () => {}, mode = "chart") {
  return (runtime: any, observer: any) => {
    const main = runtime.module();
    main.variable(observer("chart")).define("chart", ["d3"], async (bound: any) => {
      call(runtime);
      if (mode === "throw") throw new Error("chart failed after helper");
      if (mode === "timeout") return new Promise(() => {});
      return bound.create("svg").append("rect").attr("width", 10).attr("height", 10).node().parentNode;
    });
    return main;
  };
}
const caught = (arg?: any) => { try { defineStub(arg); } catch (error) { expect((error as Error).message).toBe(`helper not vendored: ${id}`); } };
function fixture(define: any) {
  NOTEBOOK_INDEX.b3__test = { name: "@b3/test", glyphs: [] };
  NOTEBOOKS.b3__test = { name: "@b3/test", glyphs: [], define, files: new Map() };
  const document = new GpuDocument(); const root = document.createElementNS(SVG_NAMESPACE, "svg");
  return { root, run: () => runNotebookFixture("notebook:b3__test", root, document) };
}

describe("registered-runtime accounting", () => {
  it.each([
    ["plain object", () => ({})], ["frozen object", () => Object.freeze({})],
    ["proxy", (runtime: any) => new Proxy(runtime, {})], ["primitive", () => 1], ["omitted", () => undefined],
  ])("a caught stub call with %s renders a rectangle but fails via spoofed use", async (_label, arg) => {
    const define = notebook((runtime) => caught(arg(runtime)));
    const run = await runNotebook({ ...options(), define }); dispose.push(run.dispose);
    expect(run.errors.size).toBe(0); expect(run.values.get("chart").querySelectorAll("rect")).toHaveLength(1);
    expect(run.stubUse).toEqual({ own: [], spoofed: 1 });
    const f = fixture(define);
    const error = await f.run().catch((e) => e);
    expect(error).toBeInstanceOf(Error); expect(error.message).toContain("unattributed");
    expect(notebookFailure(error).helperStubs).toEqual([id]);
    expect(f.root.querySelectorAll("rect")).toHaveLength(1);
  });
  it("the real registered runtime fails via own use", async () => {
    const define = notebook((runtime) => caught(runtime));
    const run = await runNotebook({ ...options(), define }); dispose.push(run.dispose);
    expect(run.stubUse).toEqual({ own: [id], spoofed: 0 });
    const f = fixture(define); await expect(f.run()).rejects.toThrow(`helper not vendored: ${id}`);
    expect(f.root.querySelectorAll("rect")).toHaveLength(1);
  });
  it("chart-only passes with own [] and spoofed 0 despite earlier fallback calls", async () => {
    caught({});
    const run = await runNotebook({ ...options(), define: notebook() }); dispose.push(run.dispose);
    expect(run.stubUse).toEqual({ own: [], spoofed: 0 });
    const f = fixture(notebook()); const finished = await f.run(); dispose.push(finished.dispose);
    expect(finished.stubUse()).toEqual({ own: [], spoofed: 0 });
    const published = vi.fn(); publishNotebookResult(finished, published);
    expect(published).toHaveBeenCalledWith({ helperStubs: [] });
  });
  it("after unregister, an old runtime goes to fallback, not its own list", async () => {
    let a: any;
    const run = await runNotebook({ ...options(), define: notebook((runtime) => { a = runtime; caught(runtime); }) });
    expect(a).toBeDefined(); expect(stubUsage(a)).toEqual([id]);
    const before = stubInvocations(undefined); caught(a);
    expect(stubInvocations(undefined)).toBe(before + 1); expect(stubUsage(a)).toEqual([id]);
    expect(run.stubUse).toEqual({ own: [id], spoofed: 0 });
  });
  it("the scoring interval runs from run start until the page publishes its result; a late A call conservatively blames running B", async () => {
    let a: any;
    const runA = await runNotebook({ ...options(), define: notebook((runtime) => { a = runtime; }) }); runA.dispose();
    const publishedA = structuredClone(runA.stubUse);
    let release!: () => void; let started!: () => void;
    const ready = new Promise<void>((resolve) => { started = resolve; });
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const runBPromise = runNotebook({ ...options(), define(runtime: any, observer: any) {
      const main = runtime.module(); main.variable(observer("chart")).define("chart", [], async () => { started(); await hold; return "chart"; }); return main;
    } });
    await ready; caught(a); release(); const runB = await runBPromise; dispose.push(runB.dispose);
    expect(runB.stubUse).toEqual({ own: [], spoofed: 1 }); expect(runA.stubUse).toEqual(publishedA);
  });
  it.each(["throw", "timeout"])("%s path reads stubUse in finally after disposal", async (mode) => {
    const result = await runNotebook({ ...options(), define: notebook((runtime) => caught(runtime), mode), timeoutMs: 50 }).catch((error: any) => error);
    expect(result.stubUse).toEqual({ own: [id], spoofed: 0 });
    if (mode === "throw") { expect(result.errors.get("chart").message).toContain("chart failed"); result.dispose(); }
    else expect(result.message).toContain("timed out");
  });
  it("synchronous failure reads stubUse in finally", async () => {
    await expect(runNotebook({ ...options(), define: defineStub })).rejects.toMatchObject({ stubUse: { own: [id], spoofed: 0 } });
  });
  it("a call between settle and publish fails the row through the live publish check", async () => {
    let runtime: any; const f = fixture(notebook((r) => { runtime = r; }));
    const run = await f.run(); dispose.push(run.dispose);
    expect(run.stubUse()).toEqual({ own: [], spoofed: 0 });
    caught(runtime);
    expect(run.stubUse()).toEqual({ own: [], spoofed: 1 });
    const published = vi.fn(); publishNotebookResult(run, published);
    expect(published).toHaveBeenCalledWith({ error: expect.stringContaining("unattributed"), helperStubs: [id] });
  });
  it("the notebook code is not sandboxed, so a call after publication cannot change a published result", async () => {
    let runtime: any; const f = fixture(notebook((r) => { runtime = r; }));
    const run = await f.run(); dispose.push(run.dispose);
    const published = vi.fn(); publishNotebookResult(run, published);
    caught(runtime);
    expect(published).toHaveBeenCalledTimes(1); expect(published.mock.calls[0][0]).toEqual({ helperStubs: [] });
  });
  it("ordinary cell text and forged error fields do not become trusted helper metadata", async () => {
    const f = fixture(notebook(() => { throw Object.assign(new Error(`notebook X: helper not vendored: ${id}`), { helperStubs: [id] }); }));
    const error = await f.run().catch((e) => e);
    expect(error).toBeInstanceOf(Error); expect(notebookFailure(error).helperStubs).toEqual([]);
  });
});
