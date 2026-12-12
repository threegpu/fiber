import assert from "node:assert/strict";
import * as THREE from "three/webgpu";
import { lights } from "three/tsl";
import * as materialsModule from "../src/site/world-materials";
import { evaluateWorld, DAY } from "../src/site/world-state";
import { sandGeometry, worldGeometry } from "../src/site/world-geometry";

const seed = 0x53ab192, materials = materialsModule.worldMaterials(seed);
materials.underwaterMix.setName("underwaterMix");
const terrain = worldGeometry(seed), sand = sandGeometry(seed);
const renderer = new THREE.WebGPURenderer({ canvas: { width: 1, height: 1 } as HTMLCanvasElement });
renderer.backend.capabilities.getUniformBufferLimit = () => 65536;
renderer.hasFeature = () => false;
for (const [name, geometry, material] of [["land", terrain.cap, materials.land], ["sand", sand, materials.sand], ["grain", sand, materials.grain], ["animal", new THREE.SphereGeometry(), materials.glass]] as const) {
  const builder = new THREE.WGSLNodeBuilder(new THREE.Mesh(geometry, material), renderer);
  builder.camera = new THREE.PerspectiveCamera(); builder.scene = new THREE.Scene();
  builder.lightsNode = lights([new THREE.DirectionalLight(), new THREE.AmbientLight()]);
  builder.build();
  assert(builder.fragmentShader.includes("underwaterMix"), `${name} must consume the real underwater uniform`);
  assert(builder.fragmentShader.includes("waterAbsorptionColour"), `${name} must consume the tested water colour`);
  assert(builder.fragmentShader.includes("waterViewLength"), `${name} must absorb by the submerged view path`);
  assert(builder.fragmentShader.includes("exp("), `${name} needs distance-dependent transmission`);
}
assert.equal(typeof materialsModule.updateWorldWater, "function", "scene and tests must share the material updater");
for (const age of [48 * 3600, 11 * DAY, 14 * DAY, 16 * DAY, 20 * DAY]) {
  const state = evaluateWorld(seed, age);
  materialsModule.updateWorldWater(materials, state);
  assert.equal(materials.underwaterMix.value, state.underwater, "the tested state must drive the actual materials");
  assert.equal(materials.cameraWaterDepth.value, state.waterDepth);
  assert.equal(materials.tide.value, state.tide);
  if (state.waterDepth >= 0.04) assert.equal(materials.water.opacity, state.planets * 0.92, "the surface must remain available from below after the eye clears it");
}
for (const crossing of [820798.77, 1771197.88]) for (const seconds of [-2, 0, 2]) {
  materialsModule.updateWorldWater(materials, evaluateWorld(seed, crossing + seconds));
  assert.equal(materials.water.opacity, 0, "the interface must finish fading before it crosses the camera");
}
// The scene uses Three's NeutralToneMapping at exposure one. Its low-light
// branch subtracts this offset before the final sRGB conversion.
const linear = materials.waterColour.value.toArray(), minimum = Math.min(...linear);
const offset = minimum < 0.08 ? minimum - 6.25 * minimum * minimum : 0.04;
const display = linear.map(value => {
  const x = value - offset;
  return 255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
});
for (const [channel, expected] of [20, 78, 86].entries()) assert(Math.abs(display[channel] - expected) < 2, "absorbed colour must match the measured interface after the real tone mapping");
console.log("PASS: land, sand/grain and animal WGSL consume depth and view-path absorption; one shared state updater");
