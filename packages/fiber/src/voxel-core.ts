// The workletized voxel compute core: worldgen fills, edit overlay, greedy
// mesher. Every exported function is a worklet so the whole chunk build —
// fill + mesh — can run on a second Hermes runtime (react-native-worklets)
// and hand typed arrays back to the frame thread, which only wraps them in
// a BufferGeometry. The same functions run synchronously on the JS thread
// when the offload isn't enabled (web, apps without worklets).
//
// Hard constraints for this module: no three.js, no react, no class
// instances crossing function boundaries — plain data and typed arrays only.

import {
  noise3,
  sampleNoiseHeight,
  type NoiseSpec,
} from "./noise";

export const AIR = 0;

// ── Plain-data worldgen specs: what a provider sends to the worklet ────────

export interface DensityOptions {
  /** 3D noise amplitude in blocks — how far terrain departs from the
   * heightfield (overhang depth). */
  cliffAmplitude: number;
  cliffScale: number;
  /** Cave field threshold: higher = rarer caves. */
  caveThreshold: number;
  caveScale: number;
  sandLevel: number;
  snowLevel: number;
  latticeStep: number;
}

export type VoxelGenSpec =
  | { kind: "heightfield"; surface: NoiseSpec; sandLevel: number; snowLevel: number }
  | { kind: "density"; surface: NoiseSpec; options: DensityOptions };

/** Per-block face colors: 18 floats = 6 faces (+x -x +y -y +z -z) × rgb,
 * face light already multiplied in. Computed once per palette on the JS
 * thread (where THREE.Color lives) and shipped to the worklet as data. */
export type FaceColorTable = Record<number, number[]>;

/** Height field sampler the fills draw from. */
export type HeightSampler = (x: number, z: number) => number;

type PerformanceLike = { now(): number };

function nowMs(): number {
  "worklet";
  const perf = (globalThis as { performance?: PerformanceLike }).performance;
  return perf ? perf.now() : Date.now();
}

export interface VoxelMeshData {
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  index: Uint32Array;
  /** Worklet-side timings (ms) — the morning-report numbers. */
  fillMs: number;
  meshMs: number;
}

export interface VoxelBuildRequest {
  cx: number;
  cz: number;
  chunkSize: number;
  minY: number;
  height: number;
  voxelSize: number;
  gen: VoxelGenSpec;
  /** Player edits as flat [x, y, z, block] quads in world voxel coords —
   * the serializable snapshot of the edit store for this chunk's region. */
  edits?: number[];
  faceColors: FaceColorTable;
}

// ── Worldgen fills ─────────────────────────────────────────────────────────

/** Surface skin by depth: grass/sand/snow on top, dirt under, stone below. */
export function skinBlock(
  y: number,
  depthFromAir: number,
  sandLevel: number,
  snowLevel: number,
): number {
  "worklet";
  if (depthFromAir === 0) {
    if (y <= sandLevel + 1) return 4;
    if (y >= snowLevel) return 5;
    return 1;
  }
  if (depthFromAir <= 3) return 2;
  return 3;
}

/** Heightfield fill: one height sample per column, blocks by depth. Layout
 * is the mesher's: index = lz * sy * sx + ly * sx + lx. */
export function fillHeightfieldChunk(
  sandLevel: number,
  snowLevel: number,
  heightAt: HeightSampler,
  baseX: number,
  minY: number,
  baseZ: number,
  sx: number,
  sy: number,
  sz: number,
  out: Uint8Array,
): void {
  "worklet";
  for (let lz = 0; lz < sz; lz++) {
    for (let lx = 0; lx < sx; lx++) {
      const h = Math.floor(heightAt(baseX + lx, baseZ + lz));
      const base = lz * sy * sx + lx;
      for (let ly = 0; ly < sy; ly++) {
        const y = minY + ly;
        let b = AIR;
        if (y <= h) {
          b = y === h ? skinBlock(y, 0, sandLevel, snowLevel) : y >= h - 3 ? 2 : 3;
        }
        out[base + ly * sx] = b;
      }
    }
  }
}

/**
 * Density fill: a 2D surface field shaped by 3D noise (cliffs and overhangs)
 * with a carved cave field below the skin. The 3D noises are sampled on a
 * coarse lattice (every `latticeStep` voxels) and trilinearly interpolated —
 * the classic Minecraft trick that keeps chunk fills cheap.
 */
export function fillDensityChunk(
  o: DensityOptions,
  heightAt: HeightSampler,
  baseX: number,
  minY: number,
  baseZ: number,
  sx: number,
  sy: number,
  sz: number,
  out: Uint8Array,
): void {
  "worklet";
  const step = o.latticeStep;
  // Coarse lattices for the two 3D fields, world-aligned so chunk borders
  // sample identical values.
  const gx = Math.ceil(sx / step) + 1;
  const gy = Math.ceil(sy / step) + 1;
  const gz = Math.ceil(sz / step) + 1;
  const cliffL = new Float32Array(gx * gy * gz);
  const caveL = new Float32Array(gx * gy * gz);
  for (let kz = 0; kz < gz; kz++) {
    for (let ky = 0; ky < gy; ky++) {
      for (let kx = 0; kx < gx; kx++) {
        const wx = baseX + kx * step;
        const wy = minY + ky * step;
        const wz = baseZ + kz * step;
        const i = (kz * gy + ky) * gx + kx;
        cliffL[i] = (noise3(wx, wy, wz, o.cliffScale, 1) - 0.5) * 2 * o.cliffAmplitude;
        caveL[i] = noise3(wx, wy, wz, o.caveScale, 2);
      }
    }
  }
  // Per-axis lattice index + fraction tables: the per-voxel loop below is
  // then pure inlined arithmetic. Per-call closures here get 40x slower
  // under Metro's hermes-profile transpilation than in Node — this hot
  // loop runs ~150k taps per chunk.
  const xIdx = new Int32Array(sx);
  const xFrac = new Float32Array(sx);
  for (let i = 0; i < sx; i++) {
    const f = i / step;
    const ii = Math.min(gx - 2, Math.floor(f));
    xIdx[i] = ii;
    xFrac[i] = f - ii;
  }
  const yIdx = new Int32Array(sy);
  const yFrac = new Float32Array(sy);
  for (let i = 0; i < sy; i++) {
    const f = i / step;
    const ii = Math.min(gy - 2, Math.floor(f));
    yIdx[i] = ii;
    yFrac[i] = f - ii;
  }
  const zIdx = new Int32Array(sz);
  const zFrac = new Float32Array(sz);
  for (let i = 0; i < sz; i++) {
    const f = i / step;
    const ii = Math.min(gz - 2, Math.floor(f));
    zIdx[i] = ii;
    zFrac[i] = f - ii;
  }

  const solid = new Uint8Array(sy);
  const caveDepth = 2;
  for (let lz = 0; lz < sz; lz++) {
    const izBase = zIdx[lz] * gy;
    const w = zFrac[lz];
    for (let lx = 0; lx < sx; lx++) {
      const wx = baseX + lx;
      const wz = baseZ + lz;
      const surface = heightAt(wx, wz);
      const ix = xIdx[lx];
      const u = xFrac[lx];
      // Solidity pass for the column, trilinear taps inlined.
      for (let ly = 0; ly < sy; ly++) {
        const wy = minY + ly;
        const iy = yIdx[ly];
        const v = yFrac[ly];
        const b = (izBase + iy) * gx + ix;
        const zb = b + gx * gy;

        const c00 = cliffL[b] + (cliffL[b + 1] - cliffL[b]) * u;
        const c10 = cliffL[b + gx] + (cliffL[b + gx + 1] - cliffL[b + gx]) * u;
        const c01 = cliffL[zb] + (cliffL[zb + 1] - cliffL[zb]) * u;
        const c11 = cliffL[zb + gx] + (cliffL[zb + gx + 1] - cliffL[zb + gx]) * u;
        const cy0 = c00 + (c10 - c00) * v;
        const cy1 = c01 + (c11 - c01) * v;
        const cliff = cy0 + (cy1 - cy0) * w;

        let isSolid = surface - wy + cliff > 0 ? 1 : 0;
        if (isSolid && wy < surface - caveDepth) {
          const k00 = caveL[b] + (caveL[b + 1] - caveL[b]) * u;
          const k10 = caveL[b + gx] + (caveL[b + gx + 1] - caveL[b + gx]) * u;
          const k01 = caveL[zb] + (caveL[zb + 1] - caveL[zb]) * u;
          const k11 = caveL[zb + gx] + (caveL[zb + gx + 1] - caveL[zb + gx]) * u;
          const ky0 = k00 + (k10 - k00) * v;
          const ky1 = k01 + (k11 - k01) * v;
          if (ky0 + (ky1 - ky0) * w > o.caveThreshold) isSolid = 0;
        }
        solid[ly] = isSolid;
      }
      // Bedrock: the world floor is always solid — no holes to the void.
      solid[0] = 1;
      solid[1] = 1;
      // Skin pass, top-down. Only SKY-connected air grants surface skin —
      // cave air below the first solid leaves stone walls, not grass.
      const base = lz * sy * sx + lx;
      let depth = 1000;
      let sky = true;
      for (let ly = sy - 1; ly >= 0; ly--) {
        if (!solid[ly]) {
          out[base + ly * sx] = AIR;
          depth = sky ? 0 : 1000;
        } else {
          out[base + ly * sx] = skinBlock(minY + ly, depth, o.sandLevel, o.snowLevel);
          depth++;
          sky = false;
        }
      }
    }
  }
}

/** Overlay player edits ([x, y, z, block] quads) on a filled padded chunk. */
export function applyVoxelEdits(
  edits: number[],
  baseX: number,
  minY: number,
  baseZ: number,
  sx: number,
  sy: number,
  sz: number,
  out: Uint8Array,
): void {
  "worklet";
  for (let i = 0; i < edits.length; i += 4) {
    const lx = edits[i] - baseX;
    const ly = edits[i + 1] - minY;
    const lz = edits[i + 2] - baseZ;
    if (lx >= 0 && lx < sx && ly >= 0 && ly < sy && lz >= 0 && lz < sz) {
      out[lz * sy * sx + ly * sx + lx] = edits[i + 3];
    }
  }
}

// ── Greedy mesher ──────────────────────────────────────────────────────────

const FACE_DIR = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
] as const;

/**
 * Greedy meshing (Lysenko sweep) over a padded block buffer (1-voxel border
 * so faces at chunk edges cull against the neighbor chunk's real blocks —
 * no seams, no double walls). For each axis, walk slices; a mask marks every
 * solid↔air boundary with ±blockId (sign = face direction); maximal
 * same-value rectangles become single quads. 5-10x fewer vertices than
 * per-face emission for identical pixels — the win Hermes feels most.
 *
 * Face colors depend only on (block, face-direction), so merged rectangles
 * are color-uniform by construction.
 */
export function meshVoxelChunk(
  blocks: Uint8Array,
  chunkSize: number,
  minY: number,
  height: number,
  voxelSize: number,
  baseX: number,
  baseZ: number,
  faceColors: FaceColorTable,
): VoxelMeshData | null {
  "worklet";
  const sx = chunkSize + 2;
  const sy = height + 2;
  const strideZ = sy * sx;
  const strideY = sx;

  // Highest solid voxel anywhere in the chunk — the face loop stops there.
  let ymax = 0;
  for (let i = 0; i < blocks.length; i++) {
    if (blocks[i] !== AIR) {
      const ly = Math.floor(i / sx) % sy;
      if (ly > ymax) ymax = ly;
    }
  }
  const lyTop = Math.min(height, ymax);

  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const index: number[] = [];

  // Axis descriptors: d = sweep axis, u/v = the in-plane axes.
  // strides in the padded buffer; sizes = in-chunk cell counts per axis;
  // world base per axis (in voxels).
  const strideOf = [1, strideY, strideZ];
  const sizeOf = [chunkSize, lyTop, chunkSize];
  const worldBase = [baseX - 1, minY - 1, baseZ - 1];

  const mask = new Int16Array(Math.max(chunkSize * chunkSize, chunkSize * (height + 2)));
  const corner = [0, 0, 0];

  for (let d = 0; d < 3; d++) {
    const u = d === 0 ? 1 : 0;
    const v = d === 2 ? 1 : 2;
    const du = strideOf[u];
    const dv = strideOf[v];
    const dd = strideOf[d];
    const sizeU = sizeOf[u];
    const sizeV = sizeOf[v];
    const sizeD = sizeOf[d];

    // Slices: face plane between cells (i-1, i) along d, i in [1, sizeD+1].
    for (let i = 1; i <= sizeD + 1; i++) {
      // Build the mask for this slice.
      let maskEmpty = true;
      for (let iv = 1; iv <= sizeV; iv++) {
        const rowBase = i * dd + iv * dv;
        const maskRow = (iv - 1) * sizeU - 1;
        for (let iu = 1; iu <= sizeU; iu++) {
          const here = blocks[rowBase + iu * du];
          const before = blocks[rowBase + iu * du - dd];
          let m = 0;
          if (before !== AIR && here === AIR && i - 1 <= sizeD) {
            m = before; // +d face of the cell before the plane
          } else if (before === AIR && here !== AIR && i <= sizeD) {
            m = -here; // -d face of the cell after the plane
          }
          mask[maskRow + iu] = m;
          if (m !== 0) maskEmpty = false;
        }
      }
      if (maskEmpty) continue;

      // Greedy rectangles over the mask.
      for (let iv = 0; iv < sizeV; iv++) {
        for (let iu = 0; iu < sizeU; ) {
          const m = mask[iv * sizeU + iu];
          if (m === 0) {
            iu++;
            continue;
          }
          // Extend width.
          let w = 1;
          while (iu + w < sizeU && mask[iv * sizeU + iu + w] === m) w++;
          // Extend height while every row cell matches.
          let h = 1;
          outer: while (iv + h < sizeV) {
            for (let k = 0; k < w; k++) {
              if (mask[(iv + h) * sizeU + iu + k] !== m) break outer;
            }
            h++;
          }

          const positive = m > 0;
          const block = positive ? m : -m;
          // face index per (axis, sign) into FACE_DIR order (+x -x +y -y +z -z)
          const f = d * 2 + (positive ? 0 : 1);
          const fc = faceColors[block];
          if (fc) {
            const r = fc[f * 3];
            const g = fc[f * 3 + 1];
            const b = fc[f * 3 + 2];
            const dir = FACE_DIR[f];
            const dx = dir[0];
            const dy = dir[1];
            const dz = dir[2];
            // Quad corners in world voxels: plane at (i-1) along d,
            // rect [iu, iu+w) x [iv, iv+h) in the u/v plane.
            const v0 = positions.length / 3;
            // World-voxel coords: padded cell c spans [worldBase+c, +1); the
            // face plane between cells (i-1, i) sits at worldBase+i, and the
            // rect's min corner is the min corner of cell (iu+1, iv+1).
            const pd = worldBase[d] + i;
            const pu = worldBase[u] + iu + 1;
            const pv = worldBase[v] + iv + 1;
            const emit = (au: number, av: number) => {
              corner[d] = pd;
              corner[u] = pu + au;
              corner[v] = pv + av;
              positions.push(
                corner[0] * voxelSize,
                corner[1] * voxelSize,
                corner[2] * voxelSize,
              );
              normals.push(dx, dy, dz);
              colors.push(r, g, b);
            };
            // CCW from outside: flip winding with the face sign. The y-axis
            // u/v pair (x, z) is left-handed where x/z's pairs are right-
            // handed, so its parity inverts.
            const ccw = d === 1 ? !positive : positive;
            if (ccw) {
              emit(0, 0);
              emit(w, 0);
              emit(w, h);
              emit(0, h);
            } else {
              emit(0, 0);
              emit(0, h);
              emit(w, h);
              emit(w, 0);
            }
            index.push(v0, v0 + 1, v0 + 2, v0, v0 + 2, v0 + 3);
          }

          // Clear the consumed rectangle.
          for (let hh = 0; hh < h; hh++) {
            for (let ww = 0; ww < w; ww++) {
              mask[(iv + hh) * sizeU + iu + ww] = 0;
            }
          }
          iu += w;
        }
      }
    }
  }

  if (positions.length === 0) return null;
  return {
    positions: Float32Array.from(positions),
    normals: Float32Array.from(normals),
    colors: Float32Array.from(colors),
    index: Uint32Array.from(index),
    fillMs: 0,
    meshMs: 0,
  };
}

/** One materialized session's worth of config, plain data end to end. */
interface VoxelSessionConfig {
  chunkSize: number;
  minY: number;
  height: number;
  voxelSize: number;
  gen: VoxelGenSpec;
  faceColors: FaceColorTable;
}

/** Deep-copy a build config into worklet-local plain data. Values arriving
 * from the RN runtime are shareable-backed: every property read crosses a
 * JSI host-object boundary. The hot loops take thousands of reads per
 * chunk; on proxied objects that turned a ~3ms fill into seconds (measured
 * 2026-07-10 on the mac shell). One up-front copy makes every subsequent
 * read a plain Hermes property load. */
function materializeConfig(req: {
  chunkSize: number;
  minY: number;
  height: number;
  voxelSize: number;
  gen: VoxelGenSpec;
  faceColors: FaceColorTable;
}): VoxelSessionConfig {
  "worklet";
  const gen = req.gen;
  const surface: NoiseSpec = {
    amplitude: gen.surface.amplitude,
    scale: gen.surface.scale,
    octaves: gen.surface.octaves,
    ridged: gen.surface.ridged,
  };
  // The optional shaping levers, copied only when the caller set them — an
  // absent lever must stay absent, not become present-and-undefined, because
  // sampleNoiseHeight reads `spec.x === undefined` to pick its default. Each
  // read here is one proxied host-object access, paid once per session
  // instead of once per sample.
  const gs = gen.surface;
  if (gs.seed !== undefined) surface.seed = gs.seed;
  if (gs.kind !== undefined) surface.kind = gs.kind;
  if (gs.gain !== undefined) surface.gain = gs.gain;
  if (gs.lacunarity !== undefined) surface.lacunarity = gs.lacunarity;
  if (gs.power !== undefined) surface.power = gs.power;
  if (gs.terraceSteps !== undefined) surface.terraceSteps = gs.terraceSteps;
  if (gs.terraceRamp !== undefined) surface.terraceRamp = gs.terraceRamp;
  if (gs.erosion !== undefined) surface.erosion = gs.erosion;
  let genCopy: VoxelGenSpec;
  if (gen.kind === "density") {
    const o = gen.options;
    genCopy = {
      kind: "density",
      surface,
      options: {
        cliffAmplitude: o.cliffAmplitude,
        cliffScale: o.cliffScale,
        caveThreshold: o.caveThreshold,
        caveScale: o.caveScale,
        sandLevel: o.sandLevel,
        snowLevel: o.snowLevel,
        latticeStep: o.latticeStep,
      },
    };
  } else {
    genCopy = {
      kind: "heightfield",
      surface,
      sandLevel: gen.sandLevel,
      snowLevel: gen.snowLevel,
    };
  }
  const faceColors: FaceColorTable = {};
  for (const key in req.faceColors) {
    const src = req.faceColors[key];
    const dst = new Array<number>(18);
    for (let i = 0; i < 18; i++) dst[i] = src[i];
    faceColors[key as unknown as number] = dst;
  }
  return {
    chunkSize: req.chunkSize,
    minY: req.minY,
    height: req.height,
    voxelSize: req.voxelSize,
    gen: genCopy,
    faceColors,
  };
}

/** The chunk build on already-plain data: fill, overlay edits, greedy-mesh. */
function buildChunkFromConfig(
  config: VoxelSessionConfig,
  cx: number,
  cz: number,
  edits: number[],
): VoxelMeshData | null {
  "worklet";
  const { chunkSize, minY, height, voxelSize, gen } = config;
  const sx = chunkSize + 2;
  const sy = height + 2;
  const blocks = new Uint8Array(sx * sy * sx);
  const baseX = cx * chunkSize;
  const baseZ = cz * chunkSize;

  const t0 = nowMs();
  const surface = gen.surface;
  const heightAt = (x: number, z: number): number => sampleNoiseHeight(surface, x, z);
  if (gen.kind === "density") {
    fillDensityChunk(gen.options, heightAt, baseX - 1, minY - 1, baseZ - 1, sx, sy, sx, blocks);
  } else {
    fillHeightfieldChunk(
      gen.sandLevel,
      gen.snowLevel,
      heightAt,
      baseX - 1,
      minY - 1,
      baseZ - 1,
      sx,
      sy,
      sx,
      blocks,
    );
  }
  if (edits.length > 0) {
    applyVoxelEdits(edits, baseX - 1, minY - 1, baseZ - 1, sx, sy, sx, blocks);
  }
  const t1 = nowMs();
  const mesh = meshVoxelChunk(
    blocks,
    chunkSize,
    minY,
    height,
    voxelSize,
    baseX,
    baseZ,
    config.faceColors,
  );
  if (mesh) {
    mesh.fillMs = t1 - t0;
    mesh.meshMs = nowMs() - t1;
  }
  return mesh;
}

type VoxelSessionStore = Record<number, VoxelSessionConfig>;

function sessionStore(): VoxelSessionStore {
  "worklet";
  const g = globalThis as { __r3fVoxelSessions?: VoxelSessionStore };
  return (g.__r3fVoxelSessions ??= {});
}

/** Install a session's config on the worklet runtime — the expensive
 * serialization (gen spec, palette colors) crosses runtimes ONCE here.
 * Subsequent builds reference it by id with a few numbers per call. */
export function initVoxelWorkletSession(
  sessionId: number,
  req: {
    chunkSize: number;
    minY: number;
    height: number;
    voxelSize: number;
    gen: VoxelGenSpec;
    faceColors: FaceColorTable;
  },
): void {
  "worklet";
  sessionStore()[sessionId] = materializeConfig(req);
}

export function disposeVoxelWorkletSession(sessionId: number): void {
  "worklet";
  delete sessionStore()[sessionId];
}

/** Per-chunk off-thread build against an installed session. The arguments
 * (and the edits snapshot) are the ONLY per-build data crossing runtimes. */
export function buildVoxelChunkForSession(
  sessionId: number,
  cx: number,
  cz: number,
  editsIn: number[] | undefined,
): VoxelMeshData | null {
  "worklet";
  const config = sessionStore()[sessionId];
  if (!config) return null;
  const edits: number[] = [];
  if (editsIn) {
    for (let i = 0; i < editsIn.length; i++) edits.push(editsIn[i]);
  }
  return buildChunkFromConfig(config, cx, cz, edits);
}

/** Batched per-chunk builds: one runtime round trip for many chunks. The
 * JS-thread turnaround between single dispatches measured ~1s under load
 * on the mac shell (pure compute is ~32ms/chunk — bench below), so builds
 * are shipped in batches: `coords` is flat [cx, cz] pairs, `editsList` a
 * per-chunk edits snapshot (null when the chunk has none). */
export function buildVoxelChunkBatchForSession(
  sessionId: number,
  coords: number[],
  editsList: (number[] | null)[],
): (VoxelMeshData | null)[] {
  "worklet";
  const count = coords.length >> 1;
  const out: (VoxelMeshData | null)[] = [];
  const config = sessionStore()[sessionId];
  if (!config) {
    for (let i = 0; i < count; i++) out.push(null);
    return out;
  }
  for (let i = 0; i < count; i++) {
    const editsIn = editsList[i];
    const edits: number[] = [];
    if (editsIn) {
      for (let j = 0; j < editsIn.length; j++) edits.push(editsIn[j]);
    }
    out.push(buildChunkFromConfig(config, coords[i * 2], coords[i * 2 + 1], edits));
  }
  return out;
}

/** Micro-benchmark: build `n` distinct chunks back-to-back entirely on the
 * worklet runtime against an installed session — isolates pure compute
 * from transport/serialization cost. Returns [totalMs, builds]. */
export function benchVoxelWorkletSession(sessionId: number, n: number): number[] {
  "worklet";
  const config = sessionStore()[sessionId];
  if (!config) return [-1, 0];
  const t0 = nowMs();
  let built = 0;
  for (let i = 0; i < n; i++) {
    const mesh = buildChunkFromConfig(config, i, 0, []);
    if (mesh) built++;
  }
  return [nowMs() - t0, built];
}

/** The single-request form: materializes the whole request per call. Kept
 * for one-off builds; the session path above is what the offload queue
 * uses — per-request serialization of the config measured ~1s/chunk on the
 * mac shell, drowning the streaming grid. */
export function buildVoxelChunkMesh(req: VoxelBuildRequest): VoxelMeshData | null {
  "worklet";
  const config = materializeConfig(req);
  const edits: number[] = [];
  if (req.edits) {
    for (let i = 0; i < req.edits.length; i++) edits.push(req.edits[i]);
  }
  return buildChunkFromConfig(config, req.cx, req.cz, edits);
}
