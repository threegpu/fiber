import { describe, expect, it } from "vitest";
import { GpuDocument, SVG_NAMESPACE } from "../../src/gpu-document";
// @ts-expect-error plain ESM scripts
import defineStub from "./helper-stub.mjs";
// @ts-expect-error plain ESM scripts
import { stubInvocations, stubUsage } from "./helper-stub-count.mjs";
// @ts-expect-error plain ESM scripts
import { NOTEBOOK_INDEX, loadNotebooks } from "./notebooks.generated.mjs";
const { NOTEBOOKS } = await loadNotebooks();
import { runNotebookFixture } from "../../../../apps/example/src/lib/d3-notebook-fixture";

describe("unattributed helper calls fail closed", () => {
  it.each([undefined, null, 1, "runtime", true])("counts a missing or non-object runtime: %j", (runtime) => {
    const before = stubInvocations(undefined);
    expect(() => defineStub(runtime)).toThrow("helper not vendored: @d3/color-legend");
    expect(stubInvocations(undefined)).toBe(before + 1);
    expect(stubUsage(undefined).at(-1)).toBe("@d3/color-legend");
  });
  it("the fixture scorer refuses even when the missing-runtime throw was caught", async () => {
    const document = new GpuDocument(); const root = document.createElementNS(SVG_NAMESPACE, "svg");
    NOTEBOOK_INDEX.b3__fallback = { name: "@b3/fallback", glyphs: [] };
    NOTEBOOKS.b3__fallback = { name: "@b3/fallback", glyphs: [], files: new Map(), define(runtime: any, observer: any) {
      const main = runtime.module();
      main.variable(observer("chart")).define("chart", ["d3"], (d3: any) => {
        try { defineStub(); } catch {}
        return d3.create("svg").append("rect").attr("width", 10).attr("height", 10).node().parentNode;
      });
      return main;
    } };
    try {
      await expect(runNotebookFixture("notebook:b3__fallback", root, document)).rejects.toThrow("notebook @b3/fallback: unattributed helper stub use");
      expect(root.querySelectorAll("rect")).toHaveLength(1);
    } finally { delete NOTEBOOKS.b3__fallback; delete NOTEBOOK_INDEX.b3__fallback; }
  });
});
