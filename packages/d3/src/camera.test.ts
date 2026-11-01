import { describe, expect, it } from "vitest";
import { GpuDocument } from "./gpu-document";
import { cameraIdentity, cameraOpen, cameraTransform, restProjection } from "./camera";

describe("document camera", () => {
  it("defaults to the shared rest identity", () => {
    const root = new GpuDocument().documentElement;
    expect(cameraTransform(root)).toBe(cameraIdentity);
    expect(cameraIdentity).toEqual({ rx: 0, ry: 0, rz: 0, fov: 50, pivot: null });
  });

  it("finds the nearest camera on itself or a deep ancestor", () => {
    const root = new GpuDocument().documentElement;
    const group = root.ownerDocument.createElement("g"); root.appendChild(group);
    const inner = root.ownerDocument.createElement("g"); group.appendChild(inner);
    const mark = root.ownerDocument.createElement("rect"); inner.appendChild(mark);
    const rootCamera = { ...cameraIdentity, rx: 10 };
    root.__camera = rootCamera;
    expect(cameraTransform(mark)).toBe(rootCamera);
    const ownCamera = { ...cameraIdentity, ry: 20 };
    inner.__camera = ownCamera;
    expect(cameraTransform(inner)).toBe(ownCamera);
    expect(cameraTransform(mark)).toBe(ownCamera);
    inner.__camera = undefined;
    expect(cameraTransform(mark)).toBe(rootCamera);
  });

  it.each(["rx", "ry", "rz", "fov", "pivot.x", "pivot.y", "pivot.z"])("rejects non-finite %s before replacing the camera", (field) => {
    const root = new GpuDocument().documentElement;
    const camera = { ...cameraIdentity, rx: 15 };
    root.__camera = camera;
    root.clearDirty();
    const revision = root.subtreeRevision;
    for (const value of [NaN, Infinity, -Infinity]) {
      const invalid = { ...cameraIdentity, pivot: [1, 2, 3] as [number, number, number] };
      if (field.startsWith("pivot.")) invalid.pivot[["pivot.x", "pivot.y", "pivot.z"].indexOf(field)] = value;
      else invalid[field as "rx" | "ry" | "rz" | "fov"] = value;
      expect(() => { root.__camera = invalid; }).toThrow(RangeError);
      expect(root.__camera).toBe(camera);
      expect(root.subtreeRevision).toBe(revision);
      expect(root.dirty).toBe(false);
    }
  });

  it.each([0, 1, -15, 30, 80, 180, 360, -720])("ignores roll %s", (rz) => {
    expect(cameraOpen({ ...cameraIdentity, rz })).toBe(0);
  });

  it.each([
    [0, 0, 0], [15, 0, 0.5], [30, 0, 1], [80, 0, 1],
    [0, 15, 0.5], [0, 30, 1], [0, 80, 1], [-15, 0, 0.5], [0, -15, 0.5],
  ])("opens from tilt %s and turn %s", (rx, ry, expected) => {
    expect(cameraOpen({ ...cameraIdentity, rx, ry })).toBeCloseTo(expected, 14);
  });

  it("uses the true view angle for combined rotations", () => {
    // Rotating 10 degrees about each axis tilts the view by 14.106 degrees, not 20.
    expect(cameraOpen({ ...cameraIdentity, rx: 10, ry: 10 })).toBeCloseTo(14.10604426056639 / 30, 14);
  });

  it("uses resolved CSS viewport dimensions and the existing placement arithmetic", () => {
    expect(restProjection(400, 300)).toEqual({
      left: -200, right: 200, top: 150, bottom: -150, near: 0.1, far: 100,
      zoom: 1, x: 0, y: 0, z: 10,
    });
    expect(restProjection(400, 300, { x: 40, y: -20, scale: 2 })).toEqual({
      left: -200, right: 200, top: 150, bottom: -150, near: 0.1, far: 100,
      zoom: 2, x: -120, y: 65, z: 10,
    });
  });
});
