import { sampleNoiseHeight3 } from "../src/noise";
import {
  PLANET_CUBE_FACE_ORDER,
  PLANET_CUBE_SIZE,
  bakePlanetCubeField,
  cubeSphereMesh,
  decodeFloat16,
  flatCubeSphereMesh,
  planetCubeTexelDirection,
  planetSurfaceNormal,
  type PlanetCubeField,
  type PlanetMesh,
  type PlanetSpec,
  type Vec3,
} from "../src/planet";

const spec: PlanetSpec = {
  amplitude: 9,
  scale: 1.6,
  octaves: 6,
  ridged: true,
  radius: 100,
  seed: 3,
  water: 0.42,
  power: 1.7,
  terraceSteps: 8,
  terraceRamp: 0.3,
};

function equal<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) throw new Error(`${message}: ${String(actual)} !== ${String(expected)}`);
}

function near(actual: number, expected: number, tolerance: number, message: string): void {
  if (Math.abs(actual - expected) > tolerance) {
    throw new Error(`${message}: ${actual} != ${expected} within ${tolerance}`);
  }
}

function arraysEqual<T>(actual: ArrayLike<T>, expected: ArrayLike<T>, message: string): void {
  equal(actual.length, expected.length, `${message} length`);
  for (let i = 0; i < actual.length; i++) equal(actual[i], expected[i], `${message} at ${i}`);
}

function fnv1a(arrays: readonly ArrayBufferView[]): number {
  let hash = 2166136261 >>> 0;
  for (const array of arrays) {
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    for (const byte of bytes) {
      hash ^= byte;
      hash = Math.imul(hash, 16777619) >>> 0;
    }
  }
  return hash;
}

function length(x: number, y: number, z: number): number {
  return Math.hypot(x, y, z);
}

function everyTriangleFacesOut(mesh: PlanetMesh, message: string): void {
  for (let t = 0; t < mesh.index.length; t += 3) {
    const at = (slot: number): Vec3 => {
      const offset = mesh.index[t + slot] * 3;
      return [mesh.positions[offset], mesh.positions[offset + 1], mesh.positions[offset + 2]];
    };
    const a = at(0);
    const b = at(1);
    const c = at(2);
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
    const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as const;
    const outward =
      (e1[1] * e2[2] - e1[2] * e2[1]) * a[0] +
      (e1[2] * e2[0] - e1[0] * e2[2]) * a[1] +
      (e1[0] * e2[1] - e1[1] * e2[0]) * a[2];
    if (!(outward > 0)) throw new Error(`${message}: triangle ${t / 3} winds inward`);
  }
}

function assertFieldBytesEqual(actual: PlanetCubeField, expected: PlanetCubeField, message: string): void {
  equal(actual.size, expected.size, `${message} size`);
  equal(actual.terrainSamples, expected.terrainSamples, `${message} terrain samples`);
  equal(actual.colorSamples, expected.colorSamples, `${message} colour samples`);
  equal(actual.faces.length, expected.faces.length, `${message} face count`);
  for (let face = 0; face < actual.faces.length; face++) {
    const a = actual.faces[face];
    const b = expected.faces[face];
    equal(a.minHeight, b.minHeight, `${message} face ${face} minimum`);
    equal(a.maxHeight, b.maxHeight, `${message} face ${face} maximum`);
    arraysEqual(a.heights, b.heights, `${message} face ${face} heights`);
    arraysEqual(a.heightValues, b.heightValues, `${message} face ${face} full heights`);
    arraysEqual(a.normals, b.normals, `${message} face ${face} normals`);
    if (!a.colors || !b.colors) throw new Error(`${message}: face ${face} colours missing`);
    arraysEqual(a.colors, b.colors, `${message} face ${face} colours`);
  }
}

// GPU1: keep the old CPU globe byte-identical while adding the flat shell.
const cpu = cubeSphereMesh(spec, 8);
equal(fnv1a([cpu.positions, cpu.normals, cpu.index]), 0x165ddf3, "CPU globe byte contract");

const shell = flatCubeSphereMesh(spec.radius, 8);
const shellRepeat = flatCubeSphereMesh(spec.radius, 8);
arraysEqual(shell.positions, shellRepeat.positions, "flat shell positions deterministic");
arraysEqual(shell.normals, shellRepeat.normals, "flat shell normals deterministic");
arraysEqual(shell.index, shellRepeat.index, "flat shell indices deterministic");
arraysEqual(shell.index, cpu.index, "flat shell reuses CPU topology");
for (let vertex = 0; vertex < shell.positions.length / 3; vertex++) {
  const offset = vertex * 3;
  near(
    length(shell.positions[offset], shell.positions[offset + 1], shell.positions[offset + 2]),
    spec.radius,
    2e-5,
    `flat shell radius at vertex ${vertex}`,
  );
  for (let axis = 0; axis < 3; axis++) {
    near(
      shell.normals[offset + axis],
      shell.positions[offset + axis] / spec.radius,
      1e-7,
      `flat shell radial normal at vertex ${vertex} axis ${axis}`,
    );
  }
}
everyTriangleFacesOut(shell, "flat shell");
const side = 9;
for (let row = 0; row < side; row++) {
  const front = (row * side + 8) * 3;
  const right = (2 * side * side + row * side) * 3;
  arraysEqual(
    shell.positions.subarray(front, front + 3),
    shell.positions.subarray(right, right + 3),
    `flat shell +Z/+X edge row ${row}`,
  );
}

// GPU2: one canonical source-cube order. Three flips source cube maps on X;
// these directions are the world-space values stored at each image centre.
equal(PLANET_CUBE_SIZE, 65, "one production texel per 64-segment edge vertex");
arraysEqual(
  PLANET_CUBE_FACE_ORDER,
  ["+X", "-X", "+Y", "-Y", "+Z", "-Z"],
  "Three source cube face order",
);
const faceCentres: readonly Vec3[] = [
  [-1, 0, 0],
  [1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];
for (let face = 0; face < faceCentres.length; face++) {
  const direction = planetCubeTexelDirection(face, 0, 0, 1);
  for (let axis = 0; axis < 3; axis++) {
    equal(direction[axis], faceCentres[face][axis], `cube face ${face} centre axis ${axis}`);
  }
}

const size = 8;
const expectedColors: number[][] = [];
const colorAt = (direction: Vec3, height: number): Vec3 => {
  const color: Vec3 = [
    direction[0] * 0.25 + 0.5,
    direction[1] * 0.25 + 0.5,
    Math.max(0, Math.min(1, height / (spec.amplitude * 2) + 0.5)),
  ];
  expectedColors.push(color.map((channel) => Math.round(channel * 255)));
  return color;
};
const field = bakePlanetCubeField(spec, size, colorAt);
const repeatField = bakePlanetCubeField(spec, size, colorAt);
assertFieldBytesEqual(field, repeatField, "cube field deterministic");
equal(field.faces.length, 6, "cube field face count");
equal(field.terrainSamples, 6 * size * size * 5, "cube field terrain sample count");
equal(field.colorSamples, 6 * size * size, "cube field colour sample count");

const changed = bakePlanetCubeField({ ...spec, seed: (spec.seed ?? 0) + 1 }, size);
let changedHeight = false;
for (let face = 0; face < field.faces.length; face++) {
  if (field.faces[face].heights.some((value, index) => value !== changed.faces[face].heights[index])) {
    changedHeight = true;
    break;
  }
}
if (!changedHeight) throw new Error("changing the seed must change baked height bytes");

let colorSample = 0;
for (let face = 0; face < field.faces.length; face++) {
  const baked = field.faces[face];
  equal(baked.heights.length, size * size, `face ${face} R16 height count`);
  equal(baked.heightValues.length, size * size, `face ${face} R32 height count`);
  equal(baked.normals.length, size * size * 4, `face ${face} RGBA8 normal count`);
  equal(baked.colors?.length, size * size * 4, `face ${face} RGBA8 colour count`);
  let minimum = Infinity;
  let maximum = -Infinity;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const texel = y * size + x;
      const rgba = texel * 4;
      const direction = planetCubeTexelDirection(face, x, y, size);
      const expectedHeight = sampleNoiseHeight3(spec, direction[0], direction[1], direction[2]);
      minimum = Math.min(minimum, expectedHeight);
      maximum = Math.max(maximum, expectedHeight);
      const decodedHeight = decodeFloat16(baked.heights[texel]);
      equal(baked.heightValues[texel], Math.fround(expectedHeight), `face ${face} R32 height ${x},${y}`);
      const heightTolerance = Math.max(2 ** -24, Math.abs(expectedHeight) / 1024);
      near(decodedHeight, expectedHeight, heightTolerance, `face ${face} height ${x},${y}`);

      const expectedNormal = planetSurfaceNormal(spec, direction);
      const nx = baked.normals[rgba] / 255 * 2 - 1;
      const ny = baked.normals[rgba + 1] / 255 * 2 - 1;
      const nz = baked.normals[rgba + 2] / 255 * 2 - 1;
      const normalLength = length(nx, ny, nz);
      const dot = (nx * expectedNormal[0] + ny * expectedNormal[1] + nz * expectedNormal[2]) / normalLength;
      const degrees = Math.acos(Math.max(-1, Math.min(1, dot))) * 180 / Math.PI;
      if (degrees > 0.5) throw new Error(`face ${face} normal ${x},${y} error ${degrees} degrees`);
      equal(baked.normals[rgba + 3], 255, `face ${face} normal alpha ${x},${y}`);

      const expectedColor = expectedColors[colorSample++];
      if (!baked.colors) throw new Error(`face ${face} colours missing`);
      equal(baked.colors[rgba], expectedColor[0], `face ${face} colour r ${x},${y}`);
      equal(baked.colors[rgba + 1], expectedColor[1], `face ${face} colour g ${x},${y}`);
      equal(baked.colors[rgba + 2], expectedColor[2], `face ${face} colour b ${x},${y}`);
      equal(baked.colors[rgba + 3], 255, `face ${face} colour alpha ${x},${y}`);
    }
  }
  equal(baked.minHeight, minimum, `face ${face} full-precision minimum`);
  equal(baked.maxHeight, maximum, `face ${face} full-precision maximum`);
}

const withoutColor = bakePlanetCubeField(spec, 2);
equal(withoutColor.colorSamples, 0, "colour callback is optional");
for (const face of withoutColor.faces) equal(face.colors, undefined, "optional colour storage");

console.log(
  "planet GPU fixture: CPU compatibility, flat shell, cube orientation, R16 heights, RGBA8 normals/colours, determinism and sample accounting passed",
);
