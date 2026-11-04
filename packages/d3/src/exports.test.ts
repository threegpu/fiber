import { describe, expect, it, vi } from "vitest";
import * as ours from "./index";
import * as d3 from "d3";
import { select } from "d3-selection";
import { transition } from "d3-transition";

// Test the real entry exports without loading the native Canvas host.
vi.mock("@threegpu/fiber", () => ({ useCanvasOverlay() {}, useTexture() {} }));

describe("package exports", () => {
  it("re-exports every stock d3 value unchanged", () => {
    const entries = Object.entries(d3);
    expect(entries.length).toBeGreaterThan(0);
    for (const [name, value] of entries) {
      expect(Object.hasOwn(ours, name), name).toBe(true);
      expect(Reflect.get(ours, name), name).toBe(value);
    }
  });
  it("keeps the package additions without shadowing a stock name", () => {
    for (const name of ["axisDepth", "orbit", "classifyTwoPointer", "cameraTransform", "cameraIdentity", "interpolateCamera", "D3", "GpuDocument"]) {
      expect(Object.hasOwn(ours, name), name).toBe(true);
      expect(Reflect.get(ours, name), name).toBeDefined();
      expect(Object.hasOwn(d3, name), name).toBe(false);
    }
  });
  it("shares selection and transition with their direct imports", () => {
    expect(ours.select).toBe(select);
    expect(ours.transition).toBe(transition);
    const root = new ours.GpuDocument().documentElement;
    expect(ours.select(root as unknown as Element).transition).toBeTypeOf("function");
    expect(ours.select(root as unknown as Element).transition).toBe(select(root as unknown as Element).transition);
  });
});
