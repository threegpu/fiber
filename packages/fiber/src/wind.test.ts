import { describe, it, expect } from "vitest";
import {
  windDir,
  windGust,
  windSwayOffset,
  createWindBus,
  WIND_DEFAULTS,
  type WindConfig,
} from "./wind";

describe("windDir", () => {
  it("heading 0 points toward +X", () => {
    const [dx, dz] = windDir(0);
    expect(dx).toBeCloseTo(1, 10);
    expect(dz).toBeCloseTo(0, 10);
  });

  it("heading 90 points toward +Z", () => {
    const [dx, dz] = windDir(90);
    expect(dx).toBeCloseTo(0, 10);
    expect(dz).toBeCloseTo(1, 10);
  });

  it("heading 180 points toward -X", () => {
    const [dx, dz] = windDir(180);
    expect(dx).toBeCloseTo(-1, 10);
    expect(dz).toBeCloseTo(0, 5);
  });
});

describe("windGust", () => {
  const cfg: WindConfig = { heading: 0, strength: 1, gustiness: 1, speed: 1 };

  it("returns values in [0, 1] for full gustiness", () => {
    for (let t = 0; t < 10; t += 0.1) {
      const g = windGust(t, 0, 0, cfg);
      expect(g).toBeGreaterThanOrEqual(-0.001);
      expect(g).toBeLessThanOrEqual(1.001);
    }
  });

  it("returns constant 1 for zero gustiness", () => {
    const calm = { ...cfg, gustiness: 0 };
    expect(windGust(0, 0, 0, calm)).toBeCloseTo(1, 10);
    expect(windGust(5.7, 100, 200, calm)).toBeCloseTo(1, 10);
  });

  it("is deterministic", () => {
    expect(windGust(1.5, 10, 20, cfg)).toBe(windGust(1.5, 10, 20, cfg));
  });

  it("neighbours sway together (spatial coherence)", () => {
    const a = windGust(1.0, 10.0, 20.0, cfg);
    const b = windGust(1.0, 10.1, 20.0, cfg);
    expect(Math.abs(a - b)).toBeLessThan(0.05);
  });
});

describe("windSwayOffset", () => {
  const cfg: WindConfig = { heading: 0, strength: 2, gustiness: 0.5, speed: 1 };

  it("flex 0 (root) produces zero displacement", () => {
    const [dx, dz] = windSwayOffset(1.0, 10, 20, 0, cfg);
    expect(dx).toBeCloseTo(0, 10);
    expect(dz).toBeCloseTo(0, 10);
  });

  it("displacement is along wind direction", () => {
    const [dx, dz] = windSwayOffset(1.0, 10, 20, 1, cfg);
    const [dirX, dirZ] = windDir(cfg.heading);
    if (Math.abs(dx) > 0.001) {
      expect(dx / Math.abs(dx)).toBeCloseTo(dirX, 1);
    }
    expect(Math.abs(dz)).toBeLessThan(0.001);
  });

  it("strength 0 produces zero displacement", () => {
    const still = { ...cfg, strength: 0 };
    const [dx, dz] = windSwayOffset(1.0, 10, 20, 1, still);
    expect(dx).toBeCloseTo(0, 10);
    expect(dz).toBeCloseTo(0, 10);
  });
});

describe("createWindBus", () => {
  it("creates a bus with default config", () => {
    const bus = createWindBus();
    expect(bus.time.value).toBe(0);
    expect(bus.strength.value).toBe(WIND_DEFAULTS.strength);
  });

  it("tick advances time", () => {
    const bus = createWindBus();
    bus.tick(0.016);
    expect(bus.time.value).toBeCloseTo(0.016, 10);
    bus.tick(0.016);
    expect(bus.time.value).toBeCloseTo(0.032, 10);
  });

  it("set updates direction from heading", () => {
    const bus = createWindBus();
    bus.set({ heading: 90, strength: 5, gustiness: 0.3, speed: 2 });
    expect(bus.dirX.value).toBeCloseTo(0, 5);
    expect(bus.dirZ.value).toBeCloseTo(1, 5);
    expect(bus.strength.value).toBe(5);
  });
});
