import sharp from "sharp";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script, not part of the typechecked package
import { FROZEN, scoreTwin } from "./twin-score.mjs";

const W = 400;
const H = 300;
type Rect = { x: number; y: number; w: number; h: number; v?: number };

/** A white WxH picture with grey/black rectangles. */
async function image(rects: Rect[] = []) {
  const base = sharp({ create: { width: W, height: H, channels: 3, background: "#ffffff" } });
  const layers = await Promise.all(
    rects.map(async (r) => ({
      input: await sharp({ create: { width: r.w, height: r.h, channels: 3, background: { r: r.v ?? 0, g: r.v ?? 0, b: r.v ?? 0 } } }).png().toBuffer(),
      left: r.x,
      top: r.y,
    })),
  );
  return base.composite(layers).png().toBuffer();
}

const label = (text: string, i: number, over: Record<string, unknown> = {}) => ({
  text, x: 20 + i * 40, y: 100, width: 12, height: 10, anchor: "middle", transform: [1, 0, 0, 1, 0, 0], domIndex: i, axisIndex: 0, tickIndex: i, ...over,
});
const labels = (n = 3) => Array.from({ length: n }, (_, i) => label(String.fromCharCode(65 + i), i));
const inkRect = (i: number, over: Partial<Rect> = {}): Rect => ({ x: 22 + i * 40, y: 102, w: 8, h: 6, v: 0, ...over });

/** A matching pair of captures: a bar (geometry) and one ink rectangle per label (text). */
async function pair(opts: { gpuText?: Rect[]; gpuGeometry?: Rect[]; gpuLabels?: ReturnType<typeof labels>; svgText?: Rect[] } = {}) {
  const bar: Rect = { x: 50, y: 150, w: 100, h: 80, v: 70 };
  const svgText = opts.svgText ?? [0, 1, 2].map((i) => inkRect(i));
  const gpuText = opts.gpuText ?? svgText;
  const geometrySvg = await image([bar]);
  const geometryGpu = await image(opts.gpuGeometry ?? [bar]);
  const textSvg = await image(svgText);
  const textGpu = await image(gpuText);
  return {
    svg: { png: await image([bar, ...svgText]), textBounds: labels() },
    gpu: { png: await image([...(opts.gpuGeometry ?? [bar]), ...gpuText]), textBounds: opts.gpuLabels ?? labels() },
    geometry: { svg: geometrySvg, gpu: geometryGpu },
    text: { svg: textSvg, gpu: textGpu },
    width: W,
    height: H,
  };
}

describe("scoreTwin", () => {
  it("passes identical captures with zero differences everywhere", async () => {
    const r = await scoreTwin(await pair());
    expect(r.failures).toEqual([]);
    expect(r).toMatchObject({ labels: 3, nonTextDiffPx: 0, geometryDiffPx: 0, textResidualPx: 0, maxEdge: 0, blankLabels: [] });
    expect(r.chartInkRatio).toBeCloseTo(1, 5);
  });

  it("ignores differences inside a text box but counts them outside it", async () => {
    // GPU draws its label ink a few pixels off, still inside the mask: no non-text difference
    const inside = await scoreTwin(await pair({ gpuText: [0, 1, 2].map((i) => inkRect(i, { x: 24 + i * 40 })) }));
    expect(inside.nonTextDiffPx).toBe(0);
    // A stray dark block away from every label is a real difference
    const outside = await scoreTwin(await pair({ gpuGeometry: [{ x: 50, y: 150, w: 100, h: 80, v: 70 }, { x: 300, y: 200, w: 10, h: 10, v: 0 }] }));
    expect(outside.nonTextDiffPx).toBe(100);
    expect(outside.geometryDiffPx).toBe(100);
    expect(outside.failures.join("\n")).toMatch(/non-text/);
    expect(outside.failures.join("\n")).toMatch(/geometry/);
  });

  it("fails a GPU label that is blank where the SVG has ink", async () => {
    const r = await scoreTwin(await pair({ gpuText: [inkRect(0), inkRect(2)] }));
    expect(r.blankLabels).toEqual(["B"]);
    expect(r.failures.join("\n")).toMatch(/blank/);
  });

  it("fails a label whose ink edge is more than 12 px away", async () => {
    const r = await scoreTwin(await pair({ gpuText: [inkRect(0), inkRect(1), inkRect(2, { x: 22 + 80 + 14 })], gpuLabels: labels().map((l, i) => (i === 2 ? { ...l, x: l.x + 14 } : l)) }));
    expect(r.maxEdge).toBeGreaterThan(FROZEN.textEdgeTolerance);
    expect(r.failures.join("\n")).toMatch(/edge/);
  });

  it("fails text that is far too thin or far too heavy against the frozen ink bands", async () => {
    const thin = await scoreTwin(await pair({ gpuText: [0, 1, 2].map((i) => inkRect(i, { w: 8, h: 6, v: 120 })) }));
    // v=120 is dark enough to count as ink but carries about half the coverage
    expect(thin.chartInkRatio).toBeLessThan(FROZEN.inkMassChartBand[0]);
    expect(thin.failures.join("\n")).toMatch(/ink/);
  });

  it("reports a label-count mismatch as a failure instead of throwing", async () => {
    const r = await scoreTwin(await pair({ gpuLabels: labels(2) }));
    expect(r.failures.join("\n")).toMatch(/pair/);
  });

  it("reports mask size against the frozen caps as warnings, not failures", async () => {
    const big = labels().map((l) => ({ ...l, width: 40, height: 30 }));
    const p = await pair();
    const r = await scoreTwin({ ...p, svg: { ...p.svg, textBounds: big }, gpu: { ...p.gpu, textBounds: big } });
    expect(r.warnings.join("\n")).toMatch(/mask/);
    expect(r.failures.join("\n")).not.toMatch(/mask cap/);
  });

  it("freezes the canonical thresholds", () => {
    expect(FROZEN).toMatchObject({ channelTolerance: 128, textEdgeTolerance: 12, inkMassLabelBand: [0.4, 2.2], inkMassChartBand: [0.85, 1.18] });
  });
});
