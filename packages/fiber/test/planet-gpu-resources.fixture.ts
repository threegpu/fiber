import * as THREE from "three/webgpu";
import { bakePlanetCubeField, type PlanetSpec } from "../src/planet";
import { createPlanetGpuResources } from "../src/planet-gpu";

const spec: PlanetSpec = {
  amplitude: 9,
  scale: 1.6,
  octaves: 6,
  ridged: true,
  radius: 100,
  seed: 3,
  water: 0.42,
};

function equal<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) throw new Error(`${message}: ${String(actual)} !== ${String(expected)}`);
}

type CubeNode = { levelNode?: { value?: unknown; node?: { value?: unknown } } };

function cubeNodes(root: unknown): CubeNode[] {
  const found: CubeNode[] = [];
  const seen = new WeakSet<object>();
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    const node = value as Record<string, unknown>;
    if (node.isCubeTextureNode === true) {
      found.push(value as CubeNode);
      return;
    }
    for (const child of Object.values(node)) visit(child);
  };
  visit(root);
  return found;
}

const field = bakePlanetCubeField(spec, 4, (direction, height) => [
  direction[0] * 0.25 + 0.5,
  direction[1] * 0.25 + 0.5,
  height / 36 + 0.5,
]);
const resources = createPlanetGpuResources(field);

equal(resources.heightTexture.type, THREE.HalfFloatType, "height cube uses R16F storage");
equal(resources.heightTexture.format, THREE.RedFormat, "height cube is single-channel");
equal(resources.normalTexture.type, THREE.UnsignedByteType, "normal cube uses bytes");
equal(resources.normalTexture.format, THREE.RGBAFormat, "normal cube uses RGBA8");
equal(resources.colorTexture?.type, THREE.UnsignedByteType, "colour cube uses bytes");
equal(resources.colorTexture?.format, THREE.RGBAFormat, "colour cube uses RGBA8");

for (const [name, texture] of [
  ["height", resources.heightTexture],
  ["normal", resources.normalTexture],
  ["colour", resources.colorTexture],
] as const) {
  if (!texture) throw new Error(`${name} texture missing`);
  equal(texture.minFilter, THREE.NearestFilter, `${name} min filter`);
  equal(texture.magFilter, THREE.NearestFilter, `${name} mag filter`);
  equal(texture.generateMipmaps, false, `${name} mipmaps disabled`);
  equal(texture.colorSpace, THREE.NoColorSpace, `${name} stays in linear data space`);
  equal(texture.images.length, 6, `${name} cube face count`);
}

for (let face = 0; face < 6; face++) {
  equal(
    (resources.heightTexture.images[face] as THREE.DataTexture).image.data,
    field.faces[face].heights,
    `height face ${face} owns the baked bytes`,
  );
  equal(
    (resources.normalTexture.images[face] as THREE.DataTexture).image.data,
    field.faces[face].normals,
    `normal face ${face} owns the baked bytes`,
  );
  equal(
    (resources.colorTexture?.images[face] as THREE.DataTexture).image.data,
    field.faces[face].colors,
    `colour face ${face} owns the baked bytes`,
  );
}

if (!resources.material.positionNode) throw new Error("GPU planet material needs displacement");
if (!resources.material.normalNode) throw new Error("GPU planet material needs baked normals");
if (!resources.material.colorNode) throw new Error("GPU planet material needs baked colours");
for (const [name, node] of [
  ["position", resources.material.positionNode],
  ["normal", resources.material.normalNode],
  ["colour", resources.material.colorNode],
] as const) {
  const samplers = cubeNodes(node);
  equal(samplers.length, 1, `${name} graph has one cube fetch`);
  equal(
    samplers[0].levelNode?.value ?? samplers[0].levelNode?.node?.value,
    0,
    `${name} cube fetch uses explicit level zero`,
  );
}

let materialDisposals = 0;
let textureDisposals = 0;
resources.material.addEventListener("dispose", () => materialDisposals++);
for (const texture of [resources.heightTexture, resources.normalTexture, resources.colorTexture]) {
  texture?.addEventListener("dispose", () => textureDisposals++);
  for (const face of texture?.images ?? []) {
    (face as THREE.DataTexture).addEventListener("dispose", () => textureDisposals++);
  }
}
resources.dispose();
resources.dispose();
equal(materialDisposals, 1, "resource owner disposes material once");
equal(textureDisposals, 21, "resource owner disposes three cubes and eighteen faces once");

const uncolored = createPlanetGpuResources(bakePlanetCubeField(spec, 2));
equal(uncolored.colorTexture, undefined, "colour cube is optional");
equal(uncolored.material.colorNode, null, "uncoloured material uses its base colour");
uncolored.dispose();

const floatResources = createPlanetGpuResources(field, { heightFormat: "r32f" });
equal(floatResources.heightTexture.type, THREE.FloatType, "diagnostic height cube uses R32F");
equal(
  (floatResources.heightTexture.images[0] as THREE.DataTexture).image.data,
  field.faces[0].heightValues,
  "diagnostic R32F cube owns full-precision bytes",
);
floatResources.dispose();

console.log(
  "planet GPU resources fixture: texture formats, explicit vertex LOD, material nodes and one-owner disposal passed",
);
