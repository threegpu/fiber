import { describe, expect, it, vi } from "vitest";
import { qualityInput, positiveF32Step, sensitivityInput, qualityMetrics, compareQuality } from "../../test/force-quality-contract";
import { observeCombinedQuality, stepCombinedReference } from "../../test/force-combined-quality";

describe("frozen combined-force comparison", () => {
  it("stops a cancelled experiment before allocating or dispatching", async () => {
    const controller = new AbortController(); controller.abort();
    const renderer = { compute: vi.fn() };
    await expect(observeCombinedQuality(renderer as never, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(renderer.compute).not.toHaveBeenCalled();
  });
  it("adds repulsion and snapshot links before retaining velocity", () => {
    const input = [{ x: 0, y: 0, vx: 0.5, vy: 0 }, { x: 60, y: 0, vx: 0.5, vy: 0 }];
    const result = stepCombinedReference(input, [{ source: 0, target: 1 }], 1);
    // At distance60: repulsion=-0.5, link=+15, so (0.5-0.5+15)*0.6=9.
    expect(result[0].vx).toBeCloseTo(9, 12); expect(result[0].x).toBeCloseTo(9, 12);
    expect(result[1].vx).toBeCloseTo(-8.4, 12); expect(result[1].x).toBeCloseTo(51.6, 12);
    expect(input[0]).toEqual({ x: 0, y: 0, vx: 0.5, vy: 0 });
  });
  it("keeps the seed0 grid and both fixed topologies", () => {
    const dense = qualityInput("dense32", 0), chain = qualityInput("chain1024", 0);
    expect(dense.nodes).toHaveLength(32); expect(dense.links).toHaveLength(256);
    expect(dense.nodes[0]).toEqual({ x: 0, y: 0, vx: 0, vy: 0 });
    expect(chain.nodes[33]).toEqual({ x: 3, y: Math.fround(3.033), vx: 0, vy: 0 });
    expect(dense.links.slice(0, 8)).toEqual(Array.from({ length: 8 }, (_, i) => ({ source: 0, target: i + 1 })));
    expect(dense.links.at(-1)).toEqual({ source: 31, target: 7 });
    expect(chain.nodes).toHaveLength(1024); expect(chain.links).toHaveLength(1023);
    expect(chain.links[0]).toEqual({ source: 0, target: 1 });
    expect(chain.links.at(-1)).toEqual({ source: 1022, target: 1023 });
  });
  it("matches independent integer-LCG checkpoints and rounds initialization once", () => {
    expect(qualityInput("dense32", 1).nodes.slice(0, 3).map((n) => [n.x, n.y])).toEqual([
      [-52.70889663696289, -26.145864486694336], [0.8484064340591431, 40.976654052734375], [-89.89127349853516, -26.096328735351562],
    ]);
    expect(qualityInput("dense32", 19).nodes[0]).toEqual({ x: -51.31370544433594, y: -99.61231231689453, vx: 0, vy: 0 });
    const starts = new Set(Array.from({ length: 20 }, (_, seed) => JSON.stringify(qualityInput("dense32", seed).nodes)));
    expect(starts.size).toBe(20);
    for (const seed of [-1, 20, 0.5, NaN]) expect(() => qualityInput("dense32", seed)).toThrow();
  });
  it("moves one f32 increment toward positive infinity, even for negative and zero x", () => {
    expect(positiveF32Step(1)).toBe(1 + 2 ** -23);
    expect(positiveF32Step(-1)).toBe(-1 + 2 ** -24);
    expect(positiveF32Step(0)).toBe(2 ** -149);
    expect(positiveF32Step(-0)).toBe(2 ** -149);
    for (const value of [NaN, Infinity, -Infinity, 0.1]) expect(() => positiveF32Step(value)).toThrow();
    const nodes = [{ x: -1, y: 2, vx: 3, vy: 4 }];
    expect(sensitivityInput(nodes)).toEqual([{ x: -1 + 2 ** -24, y: 2, vx: 3, vy: 4 }]);
    expect(nodes).toEqual([{ x: -1, y: 2, vx: 3, vy: 4 }]);
  });
  it("measures actual distances, speed and unique overlapping pairs", () => {
    expect(qualityMetrics([{ x: 0, y: 0, vx: 3, vy: 4 }, { x: 3, y: 4, vx: 0, vy: 0 }], [{ source: 0, target: 1 }]))
      .toEqual({ linkRmsError: 25, speedRms: Math.sqrt(12.5), overlaps: 1 });
    expect(qualityMetrics([{ x: 0, y: 0 }, { x: 6, y: 0 }], [{ source: 0, target: 1, distance: 6 }]).overlaps).toBe(0);
    for (const x of [NaN, Infinity, 10001, -10001]) expect(() => qualityMetrics([{ x, y: 0 }], [{ source: 0, target: 0 }])).toThrow();
    expect(() => qualityMetrics([], [])).toThrow();
    expect(() => qualityMetrics([{ x: 0, y: 0 }], [])).toThrow();
    expect(() => qualityMetrics([{ x: 0, y: 0, vx: NaN }], [{ source: 0, target: 0 }])).toThrow();
  });
  it("uses the frozen one-sided relative margins without penalizing improvements", () => {
    const cpu = { linkRmsError: 20, speedRms: 1, overlaps: 100 };
    expect(compareQuality({ linkRmsError: 20.2, speedRms: 1.05, overlaps: 105 }, cpu).pass).toBe(true);
    for (const key of ["linkRmsError", "speedRms", "overlaps"] as const) {
      const gpu = { linkRmsError: 20.2, speedRms: 1.05, overlaps: 105 }; gpu[key] += 0.000001;
      expect(compareQuality(gpu, cpu)[key]).toBe(false); expect(compareQuality(gpu, cpu).pass).toBe(false);
    }
    expect(compareQuality({ linkRmsError: 0, speedRms: 0, overlaps: 0 }, cpu).pass).toBe(true);
  });
  it("uses the frozen absolute margins near zero and refuses nonfinite metrics", () => {
    const cpu = { linkRmsError: 0, speedRms: 0, overlaps: 0 };
    expect(compareQuality({ linkRmsError: 0.1, speedRms: 0.01, overlaps: 2 }, cpu).pass).toBe(true);
    expect(compareQuality({ ...cpu, linkRmsError: 0.100001 }, cpu).pass).toBe(false);
    expect(compareQuality({ ...cpu, speedRms: 0.010001 }, cpu).pass).toBe(false);
    expect(compareQuality({ ...cpu, overlaps: 3 }, cpu).pass).toBe(false);
    expect(() => compareQuality({ ...cpu, speedRms: NaN }, cpu)).toThrow();
  });
});
