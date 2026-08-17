import { sampleNoiseHeight3, type NoiseSpec } from "./noise";

export type Vec3 = readonly [number, number, number];

/** Shared field settings plus the planet-only radius and water quantile.
 *
 * `erosion` and `kind` are OMITTED, not ignored. `sampleNoiseHeight3` cannot
 * honour either — erosion damps on an analytic 2D slope derivative that has to
 * be rederived on a curved surface, and the voronoi lattice is planar — so the
 * type refuses them rather than accepting a lever it will silently drop. */
export interface PlanetSpec extends Omit<NoiseSpec, "erosion" | "kind"> {
  radius: number;
  water: number;
}

export interface PlanetMesh {
  positions: Float32Array;
  normals: Float32Array;
  index: Uint32Array;
}

export interface PlanetFrame {
  up: Vec3;
  east: Vec3;
  north: Vec3;
}

/** Three's source cube image order. `CubeTextureNode` flips source maps on X,
 * so image 0 contains world -X and image 1 contains world +X. Use
 * `planetCubeTexelDirection` instead of restating that backend convention. */
export const PLANET_CUBE_FACE_ORDER = ["+X", "-X", "+Y", "-Y", "+Z", "-Z"] as const;
// The shipped globe has 64 segments and therefore 65 vertices per face edge.
// One texel per vertex makes GPU fetches exact instead of half a texel offset.
export const PLANET_CUBE_SIZE = 65;

export type PlanetCubeColorAt = (direction: Vec3, height: number) => Vec3;

export interface PlanetCubeFace {
  /** Raw IEEE 754 binary16 values in world-height units. */
  heights: Uint16Array;
  /** Full-precision source values retained for the R32F diagnostic path. */
  heightValues: Float32Array;
  /** Object-space surface normals packed from [-1, 1] to RGBA8. */
  normals: Uint8Array;
  /** Optional linear RGB biome colour packed to RGBA8. */
  colors?: Uint8Array;
  /** Full-precision extrema, before R16F conversion. */
  minHeight: number;
  maxHeight: number;
}

export interface PlanetCubeField {
  size: number;
  faces: readonly PlanetCubeFace[];
  terrainSamples: number;
  colorSamples: number;
}

export interface PlanetCubeSample {
  height: number;
  normal: Vec3;
  color?: Vec3;
  face: number;
  x: number;
  y: number;
}

/** A patch's `positions` are CELL-RELATIVE — offsets from `origin`, which is
 * where the patch's centre direction meets the surface. Absolute world position
 * is `positions[i] + origin`.
 *
 * This is not a convenience. A planet is the innermost zoom of one octree, so a
 * patch has to survive a radius that dwarfs the detail on it: at Earth scale an
 * absolute float32 position quantizes to about half a metre, and every vertex
 * of a ten-metre patch lands on the same few values. Offsets from a nearby
 * origin keep their precision at any radius. Keep this contract patch-local so
 * it composes with rebasing later; do not add an absolute-position accessor. */
export interface SurfacePatch extends PlanetMesh {
  directions: Float32Array;
  origin: Vec3;
}

type CubeFace = readonly [Vec3, Vec3, Vec3];

// The six cube faces, as (origin, uAxis, vAxis) with u,v running -1..1.
const FACES: readonly CubeFace[] = [
  [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
  [[0, 0, -1], [-1, 0, 0], [0, 1, 0]],
  [[1, 0, 0], [0, 0, -1], [0, 1, 0]],
  [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
  [[0, 1, 0], [1, 0, 0], [0, 0, -1]],
  [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
];

function normalize(x: number, y: number, z: number): Vec3 {
  const length = Math.sqrt(x * x + y * y + z * z);
  return [x / length, y / length, z / length];
}

function cubeDirection(face: CubeFace, u: number, v: number): Vec3 {
  const [origin, uAxis, vAxis] = face;
  return normalize(
    origin[0] + uAxis[0] * u + vAxis[0] * v,
    origin[1] + uAxis[1] * u + vAxis[1] * v,
    origin[2] + uAxis[2] * u + vAxis[2] * v,
  );
}

function positionAt(spec: PlanetSpec, direction: Vec3): Vec3 {
  const height = sampleNoiseHeight3(spec, direction[0], direction[1], direction[2]);
  const radius = spec.radius + height;
  return [direction[0] * radius, direction[1] * radius, direction[2] * radius];
}

export function planetSurfaceNormal(spec: PlanetSpec, direction: Vec3): Vec3 {
  const frame = planetFrame(direction);
  const epsilon = 0.004;
  const positiveEast = normalize(
    direction[0] + frame.east[0] * epsilon,
    direction[1] + frame.east[1] * epsilon,
    direction[2] + frame.east[2] * epsilon,
  );
  const negativeEast = normalize(
    direction[0] - frame.east[0] * epsilon,
    direction[1] - frame.east[1] * epsilon,
    direction[2] - frame.east[2] * epsilon,
  );
  const positiveNorth = normalize(
    direction[0] + frame.north[0] * epsilon,
    direction[1] + frame.north[1] * epsilon,
    direction[2] + frame.north[2] * epsilon,
  );
  const negativeNorth = normalize(
    direction[0] - frame.north[0] * epsilon,
    direction[1] - frame.north[1] * epsilon,
    direction[2] - frame.north[2] * epsilon,
  );
  const eastSlope =
    (sampleNoiseHeight3(spec, positiveEast[0], positiveEast[1], positiveEast[2]) -
      sampleNoiseHeight3(spec, negativeEast[0], negativeEast[1], negativeEast[2])) /
    (2 * epsilon * spec.radius);
  const northSlope =
    (sampleNoiseHeight3(spec, positiveNorth[0], positiveNorth[1], positiveNorth[2]) -
      sampleNoiseHeight3(spec, negativeNorth[0], negativeNorth[1], negativeNorth[2])) /
    (2 * epsilon * spec.radius);
  return normalize(
    direction[0] - frame.east[0] * eastSlope - frame.north[0] * northSlope,
    direction[1] - frame.east[1] * eastSlope - frame.north[1] * northSlope,
    direction[2] - frame.east[2] * eastSlope - frame.north[2] * northSlope,
  );
}

// The globe's own origin IS the planet centre, so its offsets are its absolute
// positions and it passes this.
const CENTRE: Vec3 = [0, 0, 0];

function writeVertex(
  mesh: SurfacePatch | PlanetMesh,
  vertex: number,
  spec: PlanetSpec,
  direction: Vec3,
  origin: Vec3,
): void {
  const position = positionAt(spec, direction);
  const normal = planetSurfaceNormal(spec, direction);
  const offset = vertex * 3;
  // Subtract in float64, store the small remainder. Doing it the other way —
  // storing absolutes and subtracting on read — throws the precision away
  // before anyone can use it.
  mesh.positions[offset] = position[0] - origin[0];
  mesh.positions[offset + 1] = position[1] - origin[1];
  mesh.positions[offset + 2] = position[2] - origin[2];
  mesh.normals[offset] = normal[0];
  mesh.normals[offset + 1] = normal[1];
  mesh.normals[offset + 2] = normal[2];
  if ("directions" in mesh) {
    mesh.directions[offset] = direction[0];
    mesh.directions[offset + 1] = direction[1];
    mesh.directions[offset + 2] = direction[2];
  }
}

function gridIndex(resolution: number, faces: number): Uint32Array {
  const side = resolution + 1;
  const index = new Uint32Array(faces * resolution * resolution * 6);
  let offset = 0;
  for (let face = 0; face < faces; face++) {
    const base = face * side * side;
    for (let j = 0; j < resolution; j++) {
      for (let i = 0; i < resolution; i++) {
        const a = base + j * side + i;
        const b = a + 1; // +i, which every grid here runs along its east/u axis
        const c = a + side; // +j, the north/v axis
        const d = c + 1;
        // Counter-clockwise seen from outside, so the default front face is the
        // one facing the sky. (b-a) x (c-a) is east x north, which is up.
        index[offset++] = a;
        index[offset++] = b;
        index[offset++] = c;
        index[offset++] = b;
        index[offset++] = d;
        index[offset++] = c;
      }
    }
  }
  return index;
}

/**
 * The local tangent basis at a unit direction. East is stable except at the
 * poles, where any tangent frame is valid and the X axis supplies the fallback.
 *
 * RIGHT-HANDED, and that is load-bearing: `east x north === up`. A left-handed
 * frame mirrors everything built on it — a patch grid winds backwards from the
 * globe's, and any model oriented by the frame renders as its own reflection.
 * The cross products below are in the only order that holds the identity, so
 * north points at the polar axis rather than away from it. Do not swap them.
 */
export function planetFrame(direction: Vec3): PlanetFrame {
  const up = normalize(direction[0], direction[1], direction[2]);
  const reference: Vec3 = Math.abs(up[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
  const east = normalize(
    reference[1] * up[2] - reference[2] * up[1],
    reference[2] * up[0] - reference[0] * up[2],
    reference[0] * up[1] - reference[1] * up[0],
  );
  const north = normalize(
    up[1] * east[2] - up[2] * east[1],
    up[2] * east[0] - up[0] * east[2],
    up[0] * east[1] - up[1] * east[0],
  );
  return { up, east, north };
}

/** Build six projected cube faces as one displaced, seam-free planet mesh. */
export function cubeSphereMesh(spec: PlanetSpec, resolution: number): PlanetMesh {
  const side = resolution + 1;
  const vertices = FACES.length * side * side;
  const mesh: PlanetMesh = {
    positions: new Float32Array(vertices * 3),
    normals: new Float32Array(vertices * 3),
    index: gridIndex(resolution, FACES.length),
  };
  let vertex = 0;
  for (const face of FACES) {
    for (let j = 0; j <= resolution; j++) {
      for (let i = 0; i <= resolution; i++) {
        writeVertex(
          mesh,
          vertex++,
          spec,
          cubeDirection(face, (i / resolution) * 2 - 1, (j / resolution) * 2 - 1),
          CENTRE,
        );
      }
    }
  }
  return mesh;
}

/** Build the globe topology without evaluating terrain. The GPU path displaces
 * these radial vertices; the existing CPU globe stays in `cubeSphereMesh`. */
export function flatCubeSphereMesh(radius: number, resolution: number): PlanetMesh {
  const side = resolution + 1;
  const vertices = FACES.length * side * side;
  const mesh: PlanetMesh = {
    positions: new Float32Array(vertices * 3),
    normals: new Float32Array(vertices * 3),
    index: gridIndex(resolution, FACES.length),
  };
  let vertex = 0;
  for (const face of FACES) {
    for (let j = 0; j <= resolution; j++) {
      for (let i = 0; i <= resolution; i++) {
        const direction = cubeDirection(
          face,
          (i / resolution) * 2 - 1,
          (j / resolution) * 2 - 1,
        );
        const offset = vertex++ * 3;
        mesh.positions[offset] = direction[0] * radius;
        mesh.positions[offset + 1] = direction[1] * radius;
        mesh.positions[offset + 2] = direction[2] * radius;
        mesh.normals[offset] = direction[0];
        mesh.normals[offset + 1] = direction[1];
        mesh.normals[offset + 2] = direction[2];
      }
    }
  }
  return mesh;
}

const FLOAT16_FLOAT = new Float32Array(1);
const FLOAT16_INT = new Int32Array(FLOAT16_FLOAT.buffer);

/** Encode one finite height as raw IEEE 754 binary16 bits. The terrain field
 * sits well inside binary16's finite range; overflow is still represented as
 * infinity so a bad future field fails visibly instead of wrapping. */
export function encodeFloat16(value: number): number {
  FLOAT16_FLOAT[0] = value;
  const word = FLOAT16_INT[0];
  const sign = (word >>> 16) & 0x8000;
  let exponent = (word >>> 23) & 0xff;
  const mantissa = word & 0x7fffff;
  if (exponent === 0xff) return sign | 0x7c00 | (mantissa ? 0x200 : 0);
  exponent = exponent - 127 + 15;
  if (exponent >= 0x1f) return sign | 0x7c00;
  if (exponent <= 0) return sign;
  return sign | (exponent << 10) | (mantissa >> 13);
}

/** Decode raw IEEE 754 binary16 bits. Kept beside the bake so pure fixtures can
 * prove what the GPU will receive without importing Three. */
export function decodeFloat16(bits: number): number {
  const sign = bits & 0x8000 ? -1 : 1;
  const exponent = (bits >>> 10) & 0x1f;
  const mantissa = bits & 0x3ff;
  if (exponent === 0) return sign * mantissa * 2 ** -24;
  if (exponent === 0x1f) return mantissa ? NaN : sign * Infinity;
  return sign * (1 + mantissa / 1024) * 2 ** (exponent - 15);
}

function cubeTexelDirection(face: number, x: number, y: number, size: number): Vec3 {
  const column = size === 1 ? 0 : -1 + (x * 2) / (size - 1);
  const row = size === 1 ? 0 : 1 - (y * 2) / (size - 1);
  switch (face) {
    case 0: return normalize(-1, row, -column);
    case 1: return normalize(1, row, column);
    case 2: return normalize(-column, 1, -row);
    case 3: return normalize(-column, -1, row);
    case 4: return normalize(-column, row, 1);
    default: return normalize(column, row, -1);
  }
}

/** World-space direction stored at a source cube-map texel. The face order and
 * signs match Three's `CubeTextureNode` source-texture sampling on WebGPU. */
export function planetCubeTexelDirection(
  face: number,
  x: number,
  y: number,
  size: number,
): Vec3 {
  if (!Number.isInteger(size) || size < 1) throw new RangeError("cube size must be a positive integer");
  if (!Number.isInteger(face) || face < 0 || face >= PLANET_CUBE_FACE_ORDER.length) {
    throw new RangeError("cube face must be an integer from 0 through 5");
  }
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= size || y >= size) {
    throw new RangeError("cube texel must be inside its face");
  }
  return cubeTexelDirection(face, x, y, size);
}

function byte(channel: number): number {
  return Math.round(Math.max(0, Math.min(1, channel)) * 255);
}

/** Bake the deterministic terrain field once for the GPU globe. One texel uses
 * one centre height and the same four full-precision samples as the CPU normal.
 * The optional colour callback keeps biome policy outside this library. */
export function bakePlanetCubeField(
  spec: PlanetSpec,
  size = PLANET_CUBE_SIZE,
  colorAt?: PlanetCubeColorAt,
): PlanetCubeField {
  if (!Number.isInteger(size) || size < 1) throw new RangeError("cube size must be a positive integer");
  const faces: PlanetCubeFace[] = [];
  const texels = size * size;
  for (let face = 0; face < PLANET_CUBE_FACE_ORDER.length; face++) {
    const heights = new Uint16Array(texels);
    const heightValues = new Float32Array(texels);
    const normals = new Uint8Array(texels * 4);
    const colors = colorAt ? new Uint8Array(texels * 4) : undefined;
    let minHeight = Infinity;
    let maxHeight = -Infinity;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const texel = y * size + x;
        const rgba = texel * 4;
        const direction = cubeTexelDirection(face, x, y, size);
        const height = sampleNoiseHeight3(spec, direction[0], direction[1], direction[2]);
        const normal = planetSurfaceNormal(spec, direction);
        heights[texel] = encodeFloat16(height);
        heightValues[texel] = height;
        normals[rgba] = byte(normal[0] * 0.5 + 0.5);
        normals[rgba + 1] = byte(normal[1] * 0.5 + 0.5);
        normals[rgba + 2] = byte(normal[2] * 0.5 + 0.5);
        normals[rgba + 3] = 255;
        if (colors && colorAt) {
          const color = colorAt(direction, height);
          colors[rgba] = byte(color[0]);
          colors[rgba + 1] = byte(color[1]);
          colors[rgba + 2] = byte(color[2]);
          colors[rgba + 3] = 255;
        }
        if (height < minHeight) minHeight = height;
        if (height > maxHeight) maxHeight = height;
      }
    }
    faces.push({ heights, heightValues, normals, colors, minHeight, maxHeight });
  }
  return {
    size,
    faces,
    terrainSamples: PLANET_CUBE_FACE_ORDER.length * texels * 5,
    colorSamples: colorAt ? PLANET_CUBE_FACE_ORDER.length * texels : 0,
  };
}

/** Software mirror of Three's WebGPU source-cube lookup. Production uses one
 * nearest texel per globe vertex; this function lets fixtures compare the GPU
 * payload against the CPU field at every shipped direction. */
export function samplePlanetCubeField(
  field: PlanetCubeField,
  direction: Vec3,
): PlanetCubeSample {
  const unit = normalize(direction[0], direction[1], direction[2]);
  // CubeTextureNode flips source cube maps on X before WebGPU samples them.
  const qx = -unit[0];
  const qy = unit[1];
  const qz = unit[2];
  const ax = Math.abs(qx);
  const ay = Math.abs(qy);
  const az = Math.abs(qz);
  let face: number;
  let column: number;
  let row: number;
  if (ax >= ay && ax >= az) {
    if (qx >= 0) {
      face = 0;
      column = -qz / ax;
    } else {
      face = 1;
      column = qz / ax;
    }
    row = qy / ax;
  } else if (ay >= az) {
    column = qx / ay;
    if (qy >= 0) {
      face = 2;
      row = -qz / ay;
    } else {
      face = 3;
      row = qz / ay;
    }
  } else {
    row = qy / az;
    if (qz >= 0) {
      face = 4;
      column = qx / az;
    } else {
      face = 5;
      column = -qx / az;
    }
  }
  const u = column * 0.5 + 0.5;
  const v = 0.5 - row * 0.5;
  const x = Math.max(0, Math.min(field.size - 1, Math.floor(u * field.size)));
  const y = Math.max(0, Math.min(field.size - 1, Math.floor(v * field.size)));
  const texel = y * field.size + x;
  const rgba = texel * 4;
  const data = field.faces[face];
  const nx = data.normals[rgba] / 255 * 2 - 1;
  const ny = data.normals[rgba + 1] / 255 * 2 - 1;
  const nz = data.normals[rgba + 2] / 255 * 2 - 1;
  const normal = normalize(nx, ny, nz);
  return {
    height: decodeFloat16(data.heights[texel]),
    normal,
    color: data.colors
      ? [data.colors[rgba] / 255, data.colors[rgba + 1] / 255, data.colors[rgba + 2] / 255]
      : undefined,
    face,
    x,
    y,
  };
}

/**
 * Height at the requested water quantile over the whole sphere. Fibonacci
 * directions stay near-uniform, unlike a lat/long grid that overweights poles.
 */
export function seaLevelOnSphere(spec: PlanetSpec, samples = 2000): number {
  const heights: number[] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  // Two points is the fewest that spans a diameter. Below that the ladder below
  // divides by zero and every height comes back NaN, which reads downstream as
  // "the whole planet is underwater" rather than as the bad argument it is.
  const count = samples < 2 ? 2 : samples;
  for (let i = 0; i < count; i++) {
    const y = 1 - (i / (count - 1)) * 2;
    const radius = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = golden * i;
    heights.push(sampleNoiseHeight3(spec, Math.cos(theta) * radius, y, Math.sin(theta) * radius));
  }
  heights.sort((a, b) => a - b);
  const index = Math.min(
    heights.length - 1,
    Math.max(0, Math.floor(heights.length * spec.water)),
  );
  return heights[index];
}

/**
 * Build a curved local grid centred on `direction`, sampling the same radial
 * field as the globe. Positions are offsets from `mesh.origin` — see
 * `SurfacePatch`.
 *
 * `extent` is TANGENT-PLANE width, not arc length: the grid steps along the
 * tangent plane and projects down, which is the same gnomonic mapping the cube
 * faces use, so a patch lines up with the face it sits on. The two agree to
 * within a percent while the patch is small against the planet, and diverge as
 * it grows — an `extent` of 2R covers 0.79R of actual surface. Ground-level
 * patches live in the first regime; if you want a hemisphere, mesh the globe.
 */
export function surfacePatch(
  spec: PlanetSpec,
  direction: Vec3,
  extent: number,
  resolution: number,
): SurfacePatch {
  const side = resolution + 1;
  const vertices = side * side;
  const frame = planetFrame(direction);
  const mesh: SurfacePatch = {
    positions: new Float32Array(vertices * 3),
    normals: new Float32Array(vertices * 3),
    directions: new Float32Array(vertices * 3),
    index: gridIndex(resolution, 1),
    origin: positionAt(spec, frame.up),
  };
  let vertex = 0;
  for (let j = 0; j <= resolution; j++) {
    for (let i = 0; i <= resolution; i++) {
      const east = ((i / resolution) * 2 - 1) * (extent / 2 / spec.radius);
      const north = ((j / resolution) * 2 - 1) * (extent / 2 / spec.radius);
      writeVertex(
        mesh,
        vertex++,
        spec,
        normalize(
          frame.up[0] + frame.east[0] * east + frame.north[0] * north,
          frame.up[1] + frame.east[1] * east + frame.north[1] * north,
          frame.up[2] + frame.east[2] * east + frame.north[2] * north,
        ),
        mesh.origin,
      );
    }
  }
  return mesh;
}
