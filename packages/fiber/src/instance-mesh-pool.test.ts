import { describe, expect, it } from "vitest";
import * as THREE from "three/webgpu";
import { releaseInstancedMesh, takeInstancedMesh } from "./instance-mesh-pool";

const geometry = () => new THREE.BoxGeometry(1, 1, 1);
const material = () => new THREE.MeshBasicNodeMaterial();

describe("instance mesh pool", () => {
  it("hands back a released mesh for the same renderer, geometry, material and capacity", () => {
    const gl = {}, g = geometry(), m = material();
    const first = takeInstancedMesh(gl, g, m, 1025);
    expect(first.instanceMatrix.count).toBe(1025);
    expect(first.geometry).toBe(g);
    releaseInstancedMesh(first);
    expect(takeInstancedMesh(gl, g, m, 1025)).toBe(first);
  });

  it("never hands one mesh to two holders", () => {
    const gl = {}, g = geometry(), m = material();
    const a = takeInstancedMesh(gl, g, m, 1025);
    const b = takeInstancedMesh(gl, g, m, 1025);
    expect(b).not.toBe(a);
    releaseInstancedMesh(a);
    releaseInstancedMesh(a); // a second release of the same mesh must not list it twice
    const c = takeInstancedMesh(gl, g, m, 1025);
    const d = takeInstancedMesh(gl, g, m, 1025);
    expect(c).toBe(a);
    expect(d).not.toBe(a);
    expect(d).not.toBe(b);
  });

  it("does not mix meshes across any part of the key", () => {
    const gl = {}, g = geometry(), m = material();
    const base = takeInstancedMesh(gl, g, m, 1025);
    releaseInstancedMesh(base);
    expect(takeInstancedMesh({}, g, m, 1025)).not.toBe(base);
    expect(takeInstancedMesh(gl, geometry(), m, 1025)).not.toBe(base);
    expect(takeInstancedMesh(gl, g, material(), 1025)).not.toBe(base);
    expect(takeInstancedMesh(gl, g, m, 2000)).not.toBe(base);
    expect(takeInstancedMesh(gl, g, m, 1025)).toBe(base);
  });

  it("keys a material array by the array", () => {
    const gl = {}, g = geometry(), list = [material(), material()];
    const mesh = takeInstancedMesh(gl, g, list, 1025);
    releaseInstancedMesh(mesh);
    expect(takeInstancedMesh(gl, g, [...list], 1025)).not.toBe(mesh);
    expect(takeInstancedMesh(gl, g, list, 1025)).toBe(mesh);
  });

  it("resets what a previous holder left on the mesh", () => {
    const gl = {}, g = geometry(), m = material();
    const mesh = takeInstancedMesh(gl, g, m, 1025);
    mesh.count = 7;
    mesh.visible = false;
    mesh.position.set(5, 6, 7);
    mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(1, 1, 1), 9);
    releaseInstancedMesh(mesh);
    const again = takeInstancedMesh(gl, g, m, 1025);
    expect(again.position.toArray()).toEqual([0, 0, 0]);
    expect(again.boundingSphere).toBeNull();
    expect(again.count).toBe(1025);
    expect(again.visible).toBe(true);
  });
});
