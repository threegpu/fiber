import { describe, it, expect } from "vitest";
import barkSource from "./bark.ts?raw";
import * as THREE from "three/webgpu";
import { barkMaterial, BARK_U_PERIODS } from "./bark";
import { branchingPlant, WIND_RESPONSE_KEY } from "./scatter";
import { createWindBus } from "./wind";

describe("barkMaterial — TSL FBM bark on the branch UV (M1-08)", () => {
  it("is a node material with colour, roughness and normal driven by nodes", () => {
    const m = barkMaterial();
    expect(m).toBeInstanceOf(THREE.MeshStandardNodeMaterial);
    expect(m.colorNode).toBeTruthy();
    expect(m.roughnessNode).toBeTruthy();
    expect(m.normalNode).toBeTruthy();
    // three's own normalMap node — the TBNViewMatrix path, nothing hand-rolled.
    expect((m.normalNode as { constructor: { name: string } }).constructor.name).toBe("NormalMapNode");
    expect(m.side).toBe(THREE.FrontSide);
    expect(m.metalness).toBe(0);
  });

  it("keeps colour and roughness live on the material", () => {
    const m = barkMaterial({ color: "#123456", roughness: 0.7 });
    expect(m.color.getHexString()).toBe("123456");
    expect(m.roughness).toBe(0.7);
  });

  it("bump 0 leaves three's stock normal", () => {
    expect(barkMaterial({ bump: 0 }).normalNode).toBeNull();
  });

  it("publishes the wind seam: 0 without a bus, the applied response with one", () => {
    const still = barkMaterial();
    expect(still.positionNode).toBeNull();
    expect(still.userData[WIND_RESPONSE_KEY]).toBe(0);

    const windy = barkMaterial({ wind: createWindBus(), windResponse: 0.35 });
    expect(windy.positionNode).toBeTruthy();
    expect(windy.userData[WIND_RESPONSE_KEY]).toBe(0.35);
  });

  it("every u period is an integer that doubles — the seam-free guarantee", () => {
    for (let i = 0; i < BARK_U_PERIODS.length; i++) {
      expect(Number.isInteger(BARK_U_PERIODS[i])).toBe(true);
      if (i > 0) expect(BARK_U_PERIODS[i]).toBe(BARK_U_PERIODS[i - 1] * 2);
    }
  });

  it("source guard: only three's own nodes — never an instance-matrix reconstruction", () => {
    const source = barkSource;
    expect(source).toContain("export function barkMaterial"); // the guard reads the real module, not an empty string
    for (const banned of [
      "currentInstanceMatrixNode",
      "grassUpViewNode",
      "instancedBufferAttribute",
      "instancedDynamicBufferAttribute",
      "instanceIndex",
      "onBeforeCompile",
    ]) {
      expect(source.includes(banned), banned).toBe(false);
    }
  });

  it("branchingPlant's bitangent (normal × tangent, w = +1) points UP the limb, as the bump's +v assumes", () => {
    const g = branchingPlant({ seed: 3, levels: 2, splits: 2, leafSize: 0 });
    const p = g.attributes.position;
    const n = g.attributes.normal;
    const t = g.attributes.tangent;
    const uv = g.attributes.uv;
    let checked = 0;
    for (let i = 0; i < 40; i++) {
      // The vertex one ring up shares u and has a larger v.
      let j = -1;
      for (let k = i + 1; k < Math.min(p.count, i + 60); k++) {
        if (Math.abs(uv.getX(k) - uv.getX(i)) < 1e-9 && uv.getY(k) > uv.getY(i)) { j = k; break; }
      }
      if (j < 0) continue;
      expect(t.getW(i)).toBe(1);
      const N = new THREE.Vector3().fromBufferAttribute(n, i);
      const T = new THREE.Vector3().fromBufferAttribute(t, i);
      const along = new THREE.Vector3().fromBufferAttribute(p, j).sub(new THREE.Vector3().fromBufferAttribute(p, i));
      expect(N.cross(T).dot(along)).toBeGreaterThan(0);
      checked++;
    }
    expect(checked).toBeGreaterThan(10);
  });
});
