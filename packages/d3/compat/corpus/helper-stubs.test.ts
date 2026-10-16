import { beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error plain ESM dependency, not part of the typechecked package
import { Runtime, RuntimeError } from "@observablehq/runtime";
// @ts-expect-error plain ESM script, not part of the typechecked package
import { HELPER_POLICY, helperFor, parseHelperSpecifier } from "./helper-stubs.mjs";
// @ts-expect-error plain ESM script, not part of the typechecked package
import defineStub, { stubFor } from "./helper-stub.mjs";
// @ts-expect-error plain ESM script, not part of the typechecked package
import { registerRuntime, unregisterRuntime, stubInvocations } from "./helper-stub-count.mjs";

const spec = "/@d3/color-legend.js?v=4&resolutions=9d7cc1d26bcca7c7@358";
const helper = "@d3/color-legend";
let runtime: object = {};
const invocationsAfterLoad = stubInvocations(runtime);

describe("helper specifier grammar and authority", () => {
  it("keeps the reviewed policy fixed and frozen", () => {
    expect(HELPER_POLICY).toEqual([helper]);
    expect(Object.isFrozen(HELPER_POLICY)).toBe(true);
  });

  it.each([
    [spec, helper],
    ["/@owner-2/notebook-3/2.js?v=4&resolutions=a@1", "@owner-2/notebook-3/2"],
    ["/@0/1.js?v=4&resolutions=0@9", "@0/1"],
  ])("parses the whole specifier %s", (value, name) => {
    expect(parseHelperSpecifier(value)).toBe(name);
  });

  it.each([
    "", "prefix" + spec, "https://api.observablehq.com" + spec, spec + "suffix", spec + "\n", spec + "\r",
    spec + "\r\n", spec + " ", " " + spec, spec + "#fragment", spec + "&extra=1",
    spec.replace("?v=4&resolutions=", "?resolutions=") + "&v=4",
    spec.replace("v=4", "v=3"), spec.replace("9d7cc1d26bcca7c7", "ABC"),
    spec.replace("@358", "@0"), spec.replace("@358", "@0358"), spec.replace("@358", "@-1"),
    spec.replace("@358", "@1.5"), spec.replace("9d7cc1d26bcca7c7", ""),
    spec.replace("@d3", "@D3"), spec.replace("color-legend", "color--legend"),
    spec.replace("color-legend", "../color-legend"), spec.replace("color-legend", "color%2dlegend"),
    spec.replace("color-legend", "color_legend"), spec.replace("color-legend", "color-legend/02"),
    spec.replace("color-legend", "color-legend/0"), spec.replace("color-legend", "color-legend/2/3"),
    undefined, null, 123,
  ])("rejects without normalizing %j", (value) => {
    expect(parseHelperSpecifier(value)).toBeUndefined();
  });

  it("requires an own entry, a matching parsed name and reviewed policy", () => {
    const map = { [spec]: helper };
    expect(helperFor(map, spec)).toBe(helper);
    expect(helperFor(Object.assign(Object.create(null), map), spec)).toBe(helper);
    expect(helperFor({}, spec)).toBeUndefined();
    expect(helperFor(Object.create(map), spec)).toBeUndefined();
    expect(helperFor({ [spec]: "@d3/other" }, spec)).toBeUndefined();
    const other = spec.replace("color-legend", "other");
    expect(helperFor({ [other]: helper }, other)).toBeUndefined();
    expect(helperFor({ [other]: "@d3/other" }, other)).toBeUndefined();
    expect(helperFor({ [spec + "#x"]: helper }, spec + "#x")).toBeUndefined();
  });

  it.each(["__proto__", "constructor", "toString", "hasOwnProperty"])("never treats %s as a helper", (key) => {
    expect(helperFor({}, key)).toBeUndefined();
    expect(helperFor({ [key]: helper }, key)).toBeUndefined();
    expect(helperFor(Object.create({ [key]: helper }), key)).toBeUndefined();
  });
});

describe("our inert helper stub", () => {
  beforeEach(() => { runtime = {}; registerRuntime(runtime); });

  it("loads inert with counter zero", async () => {
    const stub = await import("./helper-stub.mjs");
    expect(stub.default).toBe(defineStub);
    expect(invocationsAfterLoad).toBe(0);
    expect(stubInvocations(runtime)).toBe(0);
  });

  it("exports only the notebook-facing stub namespace", async () => {
    const ns = await import("./helper-stub.mjs");
    expect(Object.keys(ns).sort()).toEqual(["default", "stubFor"]);
    expect(() => ns.default(runtime)).toThrowError(new Error("helper not vendored: @d3/color-legend"));
    expect(stubInvocations(runtime)).toBe(1);
    expect(Reflect.get(ns, "resetStubInvocations")).toBeUndefined();
    expect(Reflect.get(ns, "stubInvocations")).toBeUndefined();
    const counter = await import("./helper-stub-count.mjs");
    expect(Object.keys(counter).sort()).toEqual(["record", "registerRuntime", "stubInvocations", "stubUsage", "unregisterRuntime"]);
    expect(stubInvocations(runtime)).toBe(1);
  });

  it("throws the fixed id and counts only for that runtime", () => {
    expect(() => defineStub(runtime)).toThrowError(new Error("helper not vendored: @d3/color-legend"));
    expect(stubInvocations(runtime)).toBe(1);
    expect(stubInvocations({})).toBe(0);
  });

  it("keeps evidence of a caught invocation", () => {
    let caught;
    try { defineStub(runtime); } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe("helper not vendored: @d3/color-legend");
    expect(stubInvocations(runtime)).toBe(1);
  });

  it("keeps each factory id fixed and shares the invocation count", () => {
    const other = stubFor("@internal/other");
    expect(stubInvocations(runtime)).toBe(0);
    expect(() => other(runtime)).toThrowError(new Error("helper not vendored: @internal/other"));
    expect(() => defineStub(runtime)).toThrowError(new Error("helper not vendored: @d3/color-legend"));
    expect(stubInvocations(runtime)).toBe(2);
  });
});

// The child import names our local stub. Resolver wiring of remote specifiers belongs to B2.
function define(runtime: any, observer: any) {
  const main = runtime.module();
  main.define("module 1", async () => runtime.module((await import("./helper-stub.mjs")).default));
  main.define("Legend", ["module 1", "@variable"], (_: any, v: any) => v.import("Legend", _));
  main.variable(observer("chart")).define("chart", [], () => "CHART OK");
  main.variable(observer("legendUse")).define("legendUse", ["Legend"], (Legend: any) => Legend("x"));
  return main;
}

describe("real Observable runtime with the compiled lazy helper wiring", () => {

  it("observes the chart without computing the unused helper", async () => {
    const runtime = new Runtime(); registerRuntime(runtime);
    const events: Array<[string, unknown]> = [];
    try {
      const value = await new Promise((resolve, reject) => {
        runtime.module(define, (name: string) => name === "chart" ? {
          fulfilled(value: unknown) { events.push([name, value]); resolve(value); },
          rejected: reject,
        } : undefined);
      });
      expect(value).toBe("CHART OK");
      expect(events).toEqual([["chart", "CHART OK"]]);
      expect(stubInvocations(runtime)).toBe(0);
    } finally {
      runtime.dispose(); unregisterRuntime(runtime);
    }
  });

  it("observing a Legend user rejects with RuntimeError and counts the helper invocation", async () => {
    const runtime = new Runtime(); registerRuntime(runtime);
    try {
      const error = await new Promise((resolve, reject) => {
        runtime.module(define, (name: string) => name === "legendUse" ? {
          fulfilled: () => reject(new Error("Legend unexpectedly computed")),
          rejected: resolve,
        } : undefined);
      });
      expect(error).toBeInstanceOf(RuntimeError);
      expect((error as Error).message).toBe("helper not vendored: @d3/color-legend");
      expect(stubInvocations(runtime)).toBe(1);
    } finally {
      runtime.dispose(); unregisterRuntime(runtime);
    }
  });
});

// @ts-expect-error plain ESM scripts, not part of the typechecked package
import { isNotebookName } from "./integrity.mjs";

describe("helper and corpus name grammars agree", () => {
  it.each([
    "@a/b", "@d3/color-legend", "@a1/b2", "@1/2", "@a-b/c-d", "@a/b/1", "@a/b/2", "@a/b/99",
    "@a/b/0", "@a/b/01", "@a/b/10", "@A/b", "@a/B", "@-a/b", "@a/-b", "@a-/b", "@a/b-",
    "@a--b/c", "@a/b--c", "@a/b/2/3", "@/b", "@a/", "@a//1", "@a/b/", "", "a/b", "@a",
    "@а/b", "@a/ｂ", "@a/b_", "@a.b/c", "@a/b?", "@a/b/1.0", "@a/b/+1", "@a/b/١", "@@a/b",
  ])("agrees for %j", (name) => {
    expect(parseHelperSpecifier("/" + name + ".js?v=4&resolutions=a@1")).toBe(isNotebookName(name) ? name : undefined);
  });
});
