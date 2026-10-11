import { readFileSync } from "node:fs";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script, not part of the typechecked package
import { FROZEN, scoreTwin } from "./twin-score.mjs";
// @ts-expect-error plain ESM script, not part of the typechecked package
import { buildCoverage, webStatus } from "./coverage.mjs";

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

  it.each(["total area", "single mask"])("fails the %s mask cap and cannot count as correct", async (cap) => {
    // Each cap is tested alone, with matching pixels and measurable label ink.
    const bounds = cap === "total area"
      ? labels(9).map((l) => ({ ...l, width: 28 }))
      : labels().map((l, i) => ({ ...l, width: i === 0 ? 31 : l.width }));
    const p = await pair({ svgText: bounds.map((_, i) => inkRect(i)) });
    const r = await scoreTwin({ ...p, svg: { ...p.svg, textBounds: bounds }, gpu: { ...p.gpu, textBounds: bounds } });
    const message = cap === "total area"
      ? "masks cover 2.10% of the canvas (calibration cap 2%)"
      : "largest label mask is 310 px (calibration cap 300)";
    expect(r).toMatchObject({ nonTextDiffPx: 0, geometryDiffPx: 0, textResidualPx: 0, measuredLabels: bounds.length });
    expect(r.chartInkRatio).toBe(1);
    expect(r.failures).toEqual([message]);
    expect(r.warnings).toEqual([]);
    const row = { slug: "d3__test", ...r, pass: r.failures.length === 0 };
    expect(webStatus(row)).toBe("pixel-pass-text-fail");
    const doc = buildCoverage({ manifest: { notebooks: [{ name: "@d3/test", version: 1, license: "isc" }] }, web: { rows: [row] } });
    expect(doc.rows[0].web.status).toBe("pixel-pass-text-fail");
    expect(doc.totals.correct).toBe(0);
  });

  it("passes masks exactly at both caps", async () => {
    const bounds = labels(8).map((l) => ({ ...l, width: 30 }));
    const p = await pair({ svgText: bounds.map((_, i) => inkRect(i)) });
    const r = await scoreTwin({ ...p, svg: { ...p.svg, textBounds: bounds }, gpu: { ...p.gpu, textBounds: bounds } });
    expect(r).toMatchObject({ maxMaskPx: 300, maskTotalFraction: 0.02, measuredLabels: 8, failures: [], warnings: [] });
  });

  it("fails identical blank captures without text bounds or geometry ink", async () => {
    const blank = await image();
    const r = await scoreTwin({
      svg: { png: blank, textBounds: [] }, gpu: { png: blank, textBounds: [] },
      geometry: { svg: blank, gpu: blank }, text: { svg: blank, gpu: blank }, width: W, height: H,
    });
    expect(r).toMatchObject({ nonTextDiffPx: 0, geometryDiffPx: 0, textResidualPx: 0, measuredLabels: 0 });
    expect(r.failures).toEqual(["empty SVG capture: no text bounds and no geometry ink"]);
    expect(webStatus({ ...r, pass: r.failures.length === 0 })).toBe("pixel-pass-text-fail");
  });

  it("fails text bounds with no measurable SVG label ink, even with geometry", async () => {
    const r = await scoreTwin(await pair({ svgText: [] }));
    expect(r).toMatchObject({ labels: 3, measuredLabels: 0, geometryDiffPx: 0, chartInkRatio: null });
    expect(r.failures).toEqual(["empty SVG text capture: no measurable label ink"]);
  });

  it("fails text whose ink never reaches the measurable label threshold", async () => {
    const r = await scoreTwin(await pair({ svgText: [0, 1, 2].map((i) => inkRect(i, { v: 128 })) }));
    expect(r).toMatchObject({ labels: 3, measuredLabels: 0, chartInkRatio: 1 });
    expect(r.failures).toEqual(["empty SVG text capture: no measurable label ink"]);
  });

  it("does not count transparent black pixels as geometry ink", async () => {
    const blank = await sharp({ create: { width: W, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    const r = await scoreTwin({
      svg: { png: blank, textBounds: [] }, gpu: { png: blank, textBounds: [] },
      geometry: { svg: blank, gpu: blank }, text: { svg: blank, gpu: blank }, width: W, height: H,
    });
    expect(r.failures).toEqual(["empty SVG capture: no text bounds and no geometry ink"]);
  });

  it("passes a legitimate chart without text when its geometry has ink", async () => {
    // Colored, faint ink is still real geometry, below inkBox's dark threshold.
    const blank = await image();
    const geometry = await sharp({ create: { width: W, height: H, channels: 4, background: "#ffffff" } })
      .composite([{ input: Buffer.from('<svg width="400" height="300"><rect x="50" y="150" width="100" height="80" fill="#fffffe"/></svg>') }])
      .png().toBuffer();
    const r = await scoreTwin({
      svg: { png: geometry, textBounds: [] }, gpu: { png: geometry, textBounds: [] },
      geometry: { svg: geometry, gpu: geometry }, text: { svg: blank, gpu: blank }, width: W, height: H,
    });
    expect(r.failures).toEqual([]);
    expect(r).toMatchObject({ labels: 0, geometryDiffPx: 0, measuredLabels: 0 });
  });
});

// Read declarations, without importing D13 (which launches Chrome on import).
const d13Source = readFileSync(new URL("../../test/twin.browser.mjs", import.meta.url), "utf8");
function d13Constants(source: string) {
  const number = (name: string) => {
    const match = source.match(new RegExp(`const ${name} = ([\\d.]+);`));
    if (!match) throw new Error(`missing D13 constant ${name}`);
    return Number(match[1]);
  };
  const band = (name: string) => {
    const match = source.match(new RegExp(`const ${name} = (\\[[^;]+\\]);`));
    if (!match) throw new Error(`missing D13 band ${name}`);
    return JSON.parse(match[1]);
  };
  const caps = source.match(/const MASK_CAPS = \{ singlePixels: ([\d.]+), totalFraction: ([\d.]+) \};/);
  if (!caps) throw new Error("missing D13 mask caps");
  return {
    channelTolerance: number("CHANNEL_TOLERANCE"),
    textEdgeTolerance: number("IN_CONTEXT_CHART_TEXT_EDGE_TOLERANCE"),
    inkMassLabelBand: band("INK_MASS_LABEL_BAND"),
    inkMassChartBand: band("INK_MASS_CHART_BAND"),
    maskCaps: { singlePixels: Number(caps[1]), totalFraction: Number(caps[2]) },
  };
}

describe("frozen D13 constants", () => {
  it("equals every corresponding constant in the canonical D13 gate", () => {
    expect(FROZEN).toEqual(d13Constants(d13Source));
  });
});
