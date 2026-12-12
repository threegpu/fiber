import assert from "node:assert/strict";
import * as THREE from "three/webgpu";
import { DAY, evaluateWorld, poolPoint, updateWorldProjection } from "../src/site/world-state";
import { sandGeometry, worldGeometry } from "../src/site/world-geometry";

for (const seed of [0x53ab192, 1, 237, 0x12345678]) {
  const p = poolPoint(seed), terrain = worldGeometry(seed, p), sand = sandGeometry(seed);
  const material = new THREE.MeshBasicMaterial();
  const capMesh = new THREE.Mesh(terrain.cap, material), sandMesh = new THREE.Mesh(sand, material);
  capMesh.name = "cap"; sandMesh.name = "sand";
  capMesh.updateMatrixWorld(); sandMesh.updateMatrixWorld();
  for (const day of [11, 13, 14, 16, 18, 20, 730]) {
    const state = evaluateWorld(seed, day * DAY);
    const camera = new THREE.PerspectiveCamera(48, 1.6);
    camera.position.fromArray(state.camera).sub(new THREE.Vector3(...p));
    camera.lookAt(new THREE.Vector3(...state.target).sub(new THREE.Vector3(...p)));
    updateWorldProjection(camera, state.distance); camera.updateMatrixWorld();
    let interior = 0;
    const ray = new THREE.Raycaster();
    for (let y = -1; y <= 1.001; y += 0.1) for (let x = -1; x <= 1.001; x += 0.1) {
      ray.setFromCamera(new THREE.Vector2(x, y), camera);
      const hits = ray.intersectObjects([capMesh, sandMesh]);
      if (!hits.some(hit => Math.abs(hit.point.x) < 0.0145 && Math.abs(hit.point.z) < 0.0145)) continue;
      interior++;
      assert.equal(hits[0].object.name, "sand", `sand first: seed=${seed} day=${day} screen=${x},${y}`);
    }
    assert(interior > 10, `raycast must reach the patch interior: seed=${seed} day=${day}, hits=${interior}`);
  }
  for (const geometry of [terrain.globe, terrain.cap, sand]) geometry.dispose();
  material.dispose();
}
console.log("PASS: real cap/sand camera raycasts, seven ages, four seeds, nonempty patch interiors");
