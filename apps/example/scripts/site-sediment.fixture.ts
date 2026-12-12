import * as THREE from "three/webgpu";
import { normalLocal, transformNormalToView, vec4 } from "three/tsl";
import assert from "node:assert/strict";
import { worldMaterials, updateWorldWater } from "../src/site/world-materials";
import { evaluateWorld, DAY } from "../src/site/world-state";
import { sandGeometry } from "../src/site/world-geometry";

const m = worldMaterials(0x53ab192);
assert(m.sedimentReveal, "sediment appearance needs a distance-driven material fade");
const sample = (distance: number) => {
  updateWorldWater(m, { ...evaluateWorld(0x53ab192, 14 * DAY), distance });
  return m.sedimentReveal.value;
};
assert.equal(sample(0.04 + 0.000001), 0);
assert.equal(sample(0.04 - 0.000001), 0, "crossing the former visibility switch must still match the land");
assert.equal(sample(0.008), 0);
assert.equal(sample(0.001), 1);
let previous = 0;
for (let distance = 0.008; distance >= 0.001; distance -= 0.00001) {
  const value = sample(distance);
  assert(value >= previous && value - previous < 0.003, "detail reveal must be continuous and monotonic");
  previous = value;
}
for (const age of [9.5 * DAY + 60, 20.5 * DAY - 60]) {
  updateWorldWater(m, evaluateWorld(0x53ab192, age));
  assert.equal(m.sedimentReveal.value, 0, "the patch must match the land at the two disc-proof ages");
}
const geometry = sandGeometry(0x53ab192);
const normal = geometry.getAttribute("bedNormal");
assert(normal?.count === geometry.getAttribute("position").count, "far sediment must shade with the original bed normals");
assert(m.sand.normalNode, "the sediment shader must blend bed and detail normals");
assert(m.grain.opacityNode === m.microReveal, "grain must fade rather than appear at a group visibility switch");
console.log("PASS: distance fade crosses 0.04 without detail; colour and normals match land at both disc-proof ages");

assert.equal(m.grain.depthWrite, true, "grain must occlude the animal and silt");

function checkNormalShader(node: NonNullable<typeof m.sand.normalNode>) {
  const material = new THREE.MeshBasicNodeMaterial();
  material.fragmentNode = vec4(node, 1);
  const renderer = new THREE.WebGPURenderer({ canvas: { width: 1, height: 1 } as HTMLCanvasElement });
  renderer.backend.capabilities.getUniformBufferLimit = () => 65536;
  renderer.hasFeature = () => false;
  const builder = new THREE.WGSLNodeBuilder(new THREE.Mesh(geometry, material), renderer);
  builder.camera = new THREE.PerspectiveCamera(); builder.scene = new THREE.Scene(); builder.build();
  assert((builder.vertexShader + builder.fragmentShader).includes("bedNormal"), "normal shader must consume bedNormal");
  assert(builder.fragmentShader.includes("sedimentReveal"), "normal shader must blend using sedimentReveal");
}
checkNormalShader(m.sand.normalNode!);
assert.throws(() => checkNormalShader(transformNormalToView(normalLocal)), /bedNormal/, "unblended normals must fail even if the colour shader still fades");
console.log("PASS: compiled normal-only shader consumes bedNormal and sedimentReveal; unblended negative control fails");
