import { sampleNoiseHeight3 } from "../src/noise";
import {
  cubeSphereMesh,
  planetFrame,
  seaLevelOnSphere,
  surfacePatch,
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

function equal(actual: number, expected: number, message: string): void {
  if (actual !== expected) throw new Error(`${message}: ${actual} !== ${expected}`);
}

function arraysEqual(actual: ArrayLike<number>, expected: ArrayLike<number>, message: string): void {
  equal(actual.length, expected.length, `${message} length`);
  for (let i = 0; i < actual.length; i++) equal(actual[i], expected[i], `${message} at ${i}`);
}

function vertex(mesh: { positions: Float32Array; normals: Float32Array }, index: number): Float32Array {
  return new Float32Array([
    mesh.positions[index * 3],
    mesh.positions[index * 3 + 1],
    mesh.positions[index * 3 + 2],
    mesh.normals[index * 3],
    mesh.normals[index * 3 + 1],
    mesh.normals[index * 3 + 2],
  ]);
}

function gridVertex(face: number, i: number, j: number, resolution: number): number {
  const side = resolution + 1;
  return face * side * side + j * side + i;
}

/** Every triangle must be counter-clockwise seen from OUTSIDE the planet, or
 * the default front face is the one nobody can see: the surface lights
 * correctly and renders as nothing. The test is that the geometric normal
 * agrees with the outward radial. */
function everyTriangleFacesOut(mesh: PlanetMesh, message: string, origin: Vec3 = [0, 0, 0]): void {
  for (let t = 0; t < mesh.index.length; t += 3) {
    const at = (slot: number): Vec3 => {
      const offset = mesh.index[t + slot] * 3;
      return [
        mesh.positions[offset] + origin[0],
        mesh.positions[offset + 1] + origin[1],
        mesh.positions[offset + 2] + origin[2],
      ];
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
    if (!(outward > 0)) throw new Error(`${message}: triangle ${t / 3} winds inward (${outward})`);
  }
}

/** `east x north === up`. A left-handed frame mirrors every mesh and every
 * model built on it, and the mirror is invisible until something asymmetric
 * renders backwards. */
function frameIsRightHanded(direction: Vec3, message: string): void {
  const { up, east, north } = planetFrame(direction);
  const cross: Vec3 = [
    east[1] * north[2] - east[2] * north[1],
    east[2] * north[0] - east[0] * north[2],
    east[0] * north[1] - east[1] * north[0],
  ];
  for (let axis = 0; axis < 3; axis++) {
    if (Math.abs(cross[axis] - up[axis]) > 1e-12) {
      throw new Error(`${message}: east x north ${cross} !== up ${up}`);
    }
  }
}

// PL1: both faces arrive at normalize(1, 0.25, 1), expressed from their
// respective (origin, uAxis, vAxis) bases at their shared edge.
const frontEdge = [0 + 1 * 1 + 0 * 0.25, 0 + 0 * 1 + 1 * 0.25, 1 + 0 * 1 + 0 * 0.25] as const;
const rightEdge = [1 + 0 * -1 + 0 * 0.25, 0 + 0 * -1 + 1 * 0.25, 0 + -1 * -1 + 0 * 0.25] as const;
const edgeLength = Math.hypot(...frontEdge);
const rightEdgeLength = Math.hypot(...rightEdge);
const leftHeight = sampleNoiseHeight3(
  spec,
  frontEdge[0] / edgeLength,
  frontEdge[1] / edgeLength,
  frontEdge[2] / edgeLength,
);
const rightHeight = sampleNoiseHeight3(
  spec,
  rightEdge[0] / rightEdgeLength,
  rightEdge[1] / rightEdgeLength,
  rightEdge[2] / rightEdgeLength,
);
equal(leftHeight, rightHeight, "shared cube-face edge must be seam-free");
equal(
  leftHeight,
  sampleNoiseHeight3(spec, frontEdge[0] / edgeLength, frontEdge[1] / edgeLength, frontEdge[2] / edgeLength),
  "3D field must be deterministic",
);

// PL2: six independent cube faces share directions, but must agree exactly at edges.
const resolution = 8;
const globe = cubeSphereMesh(spec, resolution);
const repeat = cubeSphereMesh(spec, resolution);
equal(globe.positions.length, 6 * (resolution + 1) ** 2 * 3, "cube-sphere position count");
equal(globe.normals.length, 6 * (resolution + 1) ** 2 * 3, "cube-sphere normal count");
equal(globe.index.length, 6 * resolution * resolution * 6, "cube-sphere index count");
arraysEqual(globe.positions, repeat.positions, "cube-sphere positions must be deterministic");
arraysEqual(globe.normals, repeat.normals, "cube-sphere normals must be deterministic");
arraysEqual(globe.index, repeat.index, "cube-sphere index must be deterministic");
for (let j = 0; j <= resolution; j++) {
  arraysEqual(
    vertex(globe, gridVertex(0, resolution, j, resolution)),
    vertex(globe, gridVertex(2, 0, j, resolution)),
    `cube-face edge must agree at row ${j}`,
  );
}
const lowWater = seaLevelOnSphere({ ...spec, water: 0.2 }, 256);
const highWater = seaLevelOnSphere({ ...spec, water: 0.8 }, 256);
if (lowWater > highWater) throw new Error("sea level must increase with water");
// `water` is the share of the surface under the sea. Counted on a grid of
// directions the function does not use itself, on a planet without terraces:
// those put many points at exactly one height.
const smooth: PlanetSpec = { ...spec, terraceSteps: undefined, terraceRamp: undefined };
for (const water of [0.2, 0.42, 0.8]) {
  const sea = seaLevelOnSphere({ ...smooth, water });
  let under = 0;
  const bands = 60;
  for (let band = 0; band < bands; band++) {
    const y = ((band + 0.5) / bands) * 2 - 1; // equal bands of y have equal area
    const ring = Math.sqrt(1 - y * y);
    for (let step = 0; step < bands; step++) {
      const angle = ((step + 0.5) / bands) * Math.PI * 2;
      if (sampleNoiseHeight3(smooth, Math.cos(angle) * ring, y, Math.sin(angle) * ring) < sea) under++;
    }
  }
  const share = under / (bands * bands);
  if (Math.abs(share - water) > 0.03) throw new Error(`water ${water} puts ${share.toFixed(3)} of the surface under the sea`);
}

// PL3: a patch spanning the +Z cube face samples the same field at every vertex.
// The patch grid runs i along east and j along north; on this face those are the
// cube's own u and v axes, so the two index the same way with no mirror.
//
// Positions agree only after adding `origin` back, and only to a tolerance:
// the globe rounds an absolute coordinate to float32, the patch rounds a small
// offset, and those are different roundings of the same real number. That gap
// IS the feature — the patch is carrying precision the globe has already lost.
// Normals and directions are unit vectors either way, so they must match
// exactly.
const patch = surfacePatch(spec, [0, 0, 1], spec.radius * 2, resolution);
const float32Slack = spec.radius * 1e-6;
for (let j = 0; j <= resolution; j++) {
  for (let i = 0; i <= resolution; i++) {
    const here = j * (resolution + 1) + i;
    const there = gridVertex(0, i, j, resolution);
    for (let axis = 0; axis < 3; axis++) {
      const patched = patch.positions[here * 3 + axis] + patch.origin[axis];
      const drawn = globe.positions[there * 3 + axis];
      if (Math.abs(patched - drawn) > float32Slack) {
        throw new Error(
          `surface patch must agree with globe at ${i},${j} axis ${axis}: ${patched} vs ${drawn}`,
        );
      }
      equal(
        patch.normals[here * 3 + axis],
        globe.normals[there * 3 + axis],
        `patch and globe normals must agree at ${i},${j} axis ${axis}`,
      );
    }
  }
}

// PL3, the contract itself: a patch is CELL-RELATIVE. Offsets must stay bounded
// by the patch, never grow with the planet — that is what survives a radius
// that dwarfs the detail sitting on it. A patch this wide is the worst case;
// a ground-level one is far tighter.
let widest = 0;
for (let i = 0; i < patch.positions.length; i++) {
  const magnitude = Math.abs(patch.positions[i]);
  if (magnitude > widest) widest = magnitude;
}
if (widest > spec.radius * 2) {
  throw new Error(`patch positions must be patch-local, not absolute: widest offset ${widest}`);
}
const ground = surfacePatch(spec, [0, 0, 1], 10, resolution);
let groundWidest = 0;
for (let i = 0; i < ground.positions.length; i++) {
  const magnitude = Math.abs(ground.positions[i]);
  if (magnitude > groundWidest) groundWidest = magnitude;
}
if (groundWidest > 10) {
  throw new Error(`a 10-unit patch must stay within 10 units of its origin, got ${groundWidest}`);
}
// A sample count below 2 has no diameter to walk, so it is clamped rather than
// left to divide by zero and hand back NaN for every height.
equal(seaLevelOnSphere(spec, 1), seaLevelOnSphere(spec, 2), "sea level clamps samples below 2");
if (!Number.isFinite(seaLevelOnSphere(spec, 1))) {
  throw new Error("sea level must be finite at 1 sample");
}

// PL4: the frame is right-handed everywhere, and both meshes it builds show
// their front face to the sky. These are one property: a mirrored frame is what
// makes a patch wind against the globe it sits on.
frameIsRightHanded([0, 0, 1], "frame at the +Z equator");
frameIsRightHanded([0, 1, 0], "frame at the +Y pole (fallback reference)");
frameIsRightHanded([0, -1, 0], "frame at the -Y pole (fallback reference)");
frameIsRightHanded([0.37, 0.51, -0.77], "frame at a generic direction");
everyTriangleFacesOut(globe, "cube-sphere");
everyTriangleFacesOut(patch, "surface patch on the +Z equator", patch.origin);
const polar = surfacePatch(spec, [0, 1, 0], spec.radius / 4, resolution);
everyTriangleFacesOut(polar, "polar patch", polar.origin);

console.log(
  "planet fixture: PL1 seam/determinism, PL2 mesh/sea level, PL3 patch agreement + cell-relative, PL4 handedness/winding passed",
);
