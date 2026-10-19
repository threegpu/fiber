import { describe, expect, it } from "vitest";
import { createMorphPoints } from "./morph-points";
import type { InstancedBufferAttribute } from "three/webgpu";

const from = new Float32Array([-1, 0, 0, 1, 0, 0]);
const to = new Float32Array([0, -1, 0, 0, 1, 0]);

describe("GPU morph points", () => {
  it("keeps corresponding endpoints and optional waypoints in instance buffers", () => {
    const via = new Float32Array([0, 0, -3, 0, 0, 3]);
    const points = createMorphPoints({ from, to, via });
    expect(points.geometry.instanceCount).toBe(2);
    expect([...points.geometry.getAttribute("morphFrom").array]).toEqual([
      ...from,
    ]);
    expect([...points.geometry.getAttribute("morphTo").array]).toEqual([...to]);
    expect([...points.geometry.getAttribute("morphVia").array]).toEqual([
      ...via,
    ]);
    expect(points.material.isSpriteNodeMaterial).toBe(true);
    expect(points.material.positionNode).toBeTruthy();
    points.dispose();
  });

  it("rejects mismatched, empty, incomplete, or non-finite input before rendering", () => {
    for (const bad of [
      new Float32Array(),
      new Float32Array([1]),
      new Float32Array([0, NaN, 0, 0, 0, 0]),
    ]) {
      expect(() => createMorphPoints({ from: bad, to })).toThrow();
    }
    expect(() =>
      createMorphPoints({ from, to, via: new Float32Array(3) }),
    ).toThrow();
    expect(() =>
      createMorphPoints({ from, to, colors: new Float32Array(3) }),
    ).toThrow();
  });

  it("copies caller data so later mutations cannot silently change an uploaded buffer", () => {
    const source = from.slice();
    const points = createMorphPoints({ from: source, to });
    source[0] = 900;
    expect(points.geometry.getAttribute("morphFrom").getX(0)).toBe(-1);
    points.dispose();
  });

  it("changes only uniforms during an animation, without re-uploading point arrays", () => {
    const points = createMorphPoints({ from, to });
    const attribute = points.geometry.getAttribute(
      "morphFrom",
    ) as InstancedBufferAttribute;
    const before = attribute.version;
    points.progress.value = 1;
    points.opacity.value = 0.5;
    expect(points.progress.value).toBe(1);
    expect(attribute.version).toBe(before);
    expect(points.geometry.getAttribute("morphFrom")).toBe(attribute);
    points.dispose();
  });

  it("owns and releases both GPU resources exactly once", () => {
    const points = createMorphPoints({ from, to });
    let geometries = 0;
    let materials = 0;
    points.geometry.addEventListener("dispose", () => geometries++);
    points.material.addEventListener("dispose", () => materials++);
    points.dispose();
    points.dispose();
    expect({ geometries, materials }).toEqual({ geometries: 1, materials: 1 });
  });
});
