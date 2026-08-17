import { useEffect, useMemo, useState } from "react";
import * as THREE from "three/webgpu";
import type { ThreeEvent } from "@react-three/fiber";

import { useChunkGrid, type ChunkDescriptor } from "./chunks";
import { NoiseProvider, noise3, type HeightProvider } from "./noise";
import {
  AIR,
  fillDensityChunk,
  meshVoxelChunk,
  skinBlock,
  type DensityOptions,
  type FaceColorTable,
  type VoxelBuildRequest,
  type VoxelGenSpec,
  type VoxelMeshData,
} from "./voxel-core";

// Voxel worlds on the same chunk grid that streams terrain (Galactic's
// ground floor — docs/galactic-design.md). A VoxelProvider is the seeded
// source of truth: world voxel coords in, block id out. Chunks are columns
// (chunkSize × height × chunkSize) meshed by greedy face merging with
// per-face brightness — the Minecraft read — and vertex colors, so no
// textures and no atlas are needed. The compute core (fills + mesher) lives
// in ./voxel-core as worklets: enable @react-native-three/fiber/voxel-offload
// and whole chunk builds move to a second Hermes runtime, leaving the frame
// thread to wrap returned typed arrays in a BufferGeometry.

export { AIR } from "./voxel-core";
export type { VoxelGenSpec, VoxelMeshData, VoxelBuildRequest } from "./voxel-core";

export interface VoxelProvider {
  /** Block id at integer voxel coords (0 = air). Must be deterministic. */
  blockAt(x: number, y: number, z: number): number;
  /** Optional fast path: fill a whole column [minY, minY+count) into `out`.
   * Heightfield-style providers implement this with ONE height sample
   * instead of one per voxel — the difference between ~1k and ~75k noise
   * evaluations per chunk build. */
  columnAt?(x: number, z: number, minY: number, count: number, out: Uint8Array): void;
  /** Optional fastest path: fill a whole padded chunk box at once. Layout is
   * the mesher's: index = lz * sy * sx + ly * sx + lx, world voxel =
   * (baseX + lx, minY + ly, baseZ + lz). 3D density providers implement
   * this with coarse-lattice noise + trilinear interpolation. */
  fillChunk?(
    baseX: number,
    minY: number,
    baseZ: number,
    sx: number,
    sy: number,
    sz: number,
    out: Uint8Array,
  ): void;
  /** Plain-data self-description for the off-thread build path. Providers
   * that can express their worldgen as a VoxelGenSpec get chunk fills and
   * meshing on the worklet runtime; without it (custom providers) chunks
   * build synchronously on the JS thread. */
  readonly workletSpec?: VoxelGenSpec;
}

/** Block palette: color + optional per-face top color (grass). */
export interface BlockDef {
  color: string;
  topColor?: string;
}

export const DEFAULT_PALETTE: Record<number, BlockDef> = {
  1: { color: "#7a5b3a", topColor: "#4f8f3a" }, // grass over dirt
  2: { color: "#7a5b3a" }, // dirt
  3: { color: "#808387" }, // stone
  4: { color: "#d8c88f" }, // sand
  5: { color: "#e8ecf0" }, // snow
};

/** Seeded voxel worldgen from a heightfield: grass/sand/snow skin, dirt
 * under, stone below. The same NoiseProvider family that drives terrain. */
export class HeightfieldVoxelProvider implements VoxelProvider {
  constructor(
    private readonly height: HeightProvider = new NoiseProvider(18, 0.012, 4, true),
    /** Water table in voxel Y — sand appears near it. */
    private readonly sandLevel = -2,
    /** Snow above this voxel Y. */
    private readonly snowLevel = 12,
  ) {}

  /** Off-thread buildable when the height field is a NoiseProvider. Cached:
   * chunk build effects depend on this object's identity. */
  private _workletSpec?: VoxelGenSpec;
  get workletSpec(): VoxelGenSpec | undefined {
    if (!this._workletSpec) {
      const spec = (this.height as NoiseProvider).spec;
      if (spec) {
        this._workletSpec = {
          kind: "heightfield",
          surface: spec,
          sandLevel: this.sandLevel,
          snowLevel: this.snowLevel,
        };
      }
    }
    return this._workletSpec;
  }

  private blockFor(y: number, h: number): number {
    if (y > h) return AIR;
    return skinBlock(y, h - y, this.sandLevel, this.snowLevel);
  }

  blockAt(x: number, y: number, z: number): number {
    return this.blockFor(y, Math.floor(this.height.heightAt(x, z)));
  }

  columnAt(x: number, z: number, minY: number, count: number, out: Uint8Array): void {
    const h = Math.floor(this.height.heightAt(x, z));
    for (let i = 0; i < count; i++) out[i] = this.blockFor(minY + i, h);
  }
}

// ── 3D worldgen: density terrain with cliffs, overhangs and caves ──────────

/**
 * Density worldgen: a 2D surface field shaped by 3D noise (cliffs and
 * overhangs) with a carved cave field below the skin. The chunk fill lives
 * in ./voxel-core (workletized); this class is its JS-thread face — picks,
 * single-block queries, and the plain-data spec for off-thread builds.
 */
export class DensityVoxelProvider implements VoxelProvider {
  constructor(
    private readonly surface: HeightProvider = new NoiseProvider(18, 0.012, 4, true),
    private readonly options: DensityOptions = {
      cliffAmplitude: 9,
      cliffScale: 0.04,
      caveThreshold: 0.74,
      caveScale: 0.06,
      sandLevel: -2,
      snowLevel: 12,
      latticeStep: 4,
    },
  ) {}

  /** Off-thread buildable when the surface field is a NoiseProvider. Cached:
   * chunk build effects depend on this object's identity. */
  private _workletSpec?: VoxelGenSpec;
  get workletSpec(): VoxelGenSpec | undefined {
    if (!this._workletSpec) {
      const spec = (this.surface as NoiseProvider).spec;
      if (spec) this._workletSpec = { kind: "density", surface: spec, options: this.options };
    }
    return this._workletSpec;
  }

  /** Solid test at exact voxel coords (slow path — used for picks). */
  private solidAt(x: number, y: number, z: number): boolean {
    const o = this.options;
    const surface = this.surface.heightAt(x, z);
    const cliff = (noise3(x, y, z, o.cliffScale, 1) - 0.5) * 2 * o.cliffAmplitude;
    if (surface - y + cliff <= 0) return false;
    if (y < surface - 2 && noise3(x, y, z, o.caveScale, 2) > o.caveThreshold) return false;
    return true;
  }

  blockAt(x: number, y: number, z: number): number {
    if (!this.solidAt(x, y, z)) return AIR;
    let depth = 0;
    while (depth < 4 && this.solidAt(x, y + depth + 1, z)) depth++;
    return skinBlock(
      y,
      this.solidAt(x, y + 1, z) ? depth + 1 : 0,
      this.options.sandLevel,
      this.options.snowLevel,
    );
  }

  fillChunk(
    baseX: number,
    minY: number,
    baseZ: number,
    sx: number,
    sy: number,
    sz: number,
    out: Uint8Array,
  ): void {
    fillDensityChunk(
      this.options,
      (x, z) => this.surface.heightAt(x, z),
      baseX,
      minY,
      baseZ,
      sx,
      sy,
      sz,
      out,
    );
  }
}

// ── Edits: the Galactic verb ───────────────────────────────────────────────
// Mining and terraforming are the same operation: set a voxel. The store is
// an overlay of diffs on the deterministic seeded world — exactly the
// persistence model (a world = its seed + what you changed).

type VoxelEditListener = (chunkKeys: string[]) => void;

export class VoxelEditStore {
  private columns = new Map<string, Map<number, number>>();
  private listeners = new Set<VoxelEditListener>();

  /** chunkSize must match the VoxelWorld this store drives (edit
   * notifications are per chunk, and border edits touch neighbors). */
  constructor(private readonly chunkSize: number) {}

  blockAt(x: number, y: number, z: number): number | undefined {
    return this.columns.get(`${x},${z}`)?.get(y);
  }

  column(x: number, z: number): Map<number, number> | undefined {
    return this.columns.get(`${x},${z}`);
  }

  get size(): number {
    let n = 0;
    for (const col of this.columns.values()) n += col.size;
    return n;
  }

  set(x: number, y: number, z: number, block: number): void {
    const key = `${x},${z}`;
    let col = this.columns.get(key);
    if (!col) {
      col = new Map();
      this.columns.set(key, col);
    }
    col.set(y, block);

    // Chunks whose padded sample region contains this voxel: the home chunk,
    // plus the neighbor when the voxel sits on a border (its wall may gain
    // or lose a face).
    const cs = this.chunkSize;
    const cx = Math.floor(x / cs);
    const cz = Math.floor(z / cs);
    const lx = x - cx * cs;
    const lz = z - cz * cs;
    const xs = lx === 0 ? [-1, 0] : lx === cs - 1 ? [0, 1] : [0];
    const zs = lz === 0 ? [-1, 0] : lz === cs - 1 ? [0, 1] : [0];
    const keys: string[] = [];
    for (const dx of xs) for (const dz of zs) keys.push(`${cx + dx},${cz + dz}`);
    for (const listener of this.listeners) listener(keys);
  }

  subscribe(listener: VoxelEditListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Flat [x, y, z, block] snapshot of edits inside the closed XZ region —
   * the serializable form a chunk build request carries to the worklet
   * runtime. */
  editsInRegion(minX: number, maxX: number, minZ: number, maxZ: number): number[] {
    const out: number[] = [];
    for (const [key, col] of this.columns) {
      const comma = key.indexOf(",");
      const x = Number(key.slice(0, comma));
      const z = Number(key.slice(comma + 1));
      if (x < minX || x > maxX || z < minZ || z > maxZ) continue;
      for (const [y, block] of col) out.push(x, y, z, block);
    }
    return out;
  }

  // ── Persistence: a world is its seed plus these diffs ──────────────────
  /** Compact JSON: { "x,z": [[y, block], ...], ... } */
  serialize(): string {
    const out: Record<string, Array<[number, number]>> = {};
    for (const [key, col] of this.columns) out[key] = Array.from(col.entries());
    return JSON.stringify(out);
  }

  /** Replaces all edits and notifies every affected chunk (for remesh). */
  deserialize(json: string): void {
    const data = JSON.parse(json) as Record<string, Array<[number, number]>>;
    this.columns.clear();
    const chunkKeys = new Set<string>();
    const cs = this.chunkSize;
    for (const [key, entries] of Object.entries(data)) {
      this.columns.set(key, new Map(entries));
      const [x, z] = key.split(",").map(Number);
      const cx = Math.floor(x / cs);
      const cz = Math.floor(z / cs);
      // Load is rare: bump the home chunk and its 4 neighbors rather than
      // tracking exact borders.
      chunkKeys.add(`${cx},${cz}`);
      chunkKeys.add(`${cx + 1},${cz}`);
      chunkKeys.add(`${cx - 1},${cz}`);
      chunkKeys.add(`${cx},${cz + 1}`);
      chunkKeys.add(`${cx},${cz - 1}`);
    }
    const arr = Array.from(chunkKeys);
    for (const listener of this.listeners) listener(arr);
  }
}

/** The seeded world with the player's diffs on top. */
export class EditedVoxelProvider implements VoxelProvider {
  constructor(
    private readonly base: VoxelProvider,
    private readonly store: VoxelEditStore,
  ) {}

  /** The base world's spec; the edit overlay travels separately in the
   * build request (see VoxelBuildRequest.edits). */
  get workletSpec(): VoxelGenSpec | undefined {
    return this.base.workletSpec;
  }

  blockAt(x: number, y: number, z: number): number {
    return this.store.blockAt(x, y, z) ?? this.base.blockAt(x, y, z);
  }

  columnAt(x: number, z: number, minY: number, count: number, out: Uint8Array): void {
    if (this.base.columnAt) {
      this.base.columnAt(x, z, minY, count, out);
    } else {
      for (let i = 0; i < count; i++) out[i] = this.base.blockAt(x, minY + i, z);
    }
    const edits = this.store.column(x, z);
    if (edits) {
      for (const [y, block] of edits) {
        const i = y - minY;
        if (i >= 0 && i < count) out[i] = block;
      }
    }
  }

  fillChunk(
    baseX: number,
    minY: number,
    baseZ: number,
    sx: number,
    sy: number,
    sz: number,
    out: Uint8Array,
  ): void {
    if (this.base.fillChunk) {
      this.base.fillChunk(baseX, minY, baseZ, sx, sy, sz, out);
    } else {
      const column = new Uint8Array(sy);
      for (let lz = 0; lz < sz; lz++) {
        for (let lx = 0; lx < sx; lx++) {
          this.columnAt(baseX + lx, baseZ + lz, minY, sy, column);
          const base = lz * sy * sx + lx;
          for (let ly = 0; ly < sy; ly++) out[base + ly * sx] = column[ly];
        }
      }
      return; // columnAt already applied edits
    }
    // Overlay diffs on the base fill.
    for (let lz = 0; lz < sz; lz++) {
      for (let lx = 0; lx < sx; lx++) {
        const edits = this.store.column(baseX + lx, baseZ + lz);
        if (!edits) continue;
        const base = lz * sy * sx + lx;
        for (const [y, block] of edits) {
          const ly = y - minY;
          if (ly >= 0 && ly < sy) out[base + ly * sx] = block;
        }
      }
    }
  }
}

// Minecraft-style face light: top bright, bottom dark, sides in between so
// the cubes read without any lighting setup (material is lit too; this is
// baked contrast).
const FACE_LIGHT = [0.82, 0.82, 1.0, 0.5, 0.72, 0.72] as const; // +x -x +y -y +z -z

// Per-block face colors as plain data (light pre-multiplied): what the
// mesher consumes, on either runtime. THREE.Color parsing happens here, on
// the JS thread, once per palette.
const faceColorCache = new WeakMap<Record<number, BlockDef>, FaceColorTable>();
export function paletteFaceColors(palette: Record<number, BlockDef>): FaceColorTable {
  const cached = faceColorCache.get(palette);
  if (cached) return cached;
  const color = new THREE.Color();
  const table: FaceColorTable = {};
  for (const [id, def] of Object.entries(palette)) {
    const rgb = new Array<number>(18);
    for (let f = 0; f < 6; f++) {
      color.set(f === 2 && def.topColor ? def.topColor : def.color);
      rgb[f * 3] = color.r * FACE_LIGHT[f];
      rgb[f * 3 + 1] = color.g * FACE_LIGHT[f];
      rgb[f * 3 + 2] = color.b * FACE_LIGHT[f];
    }
    table[Number(id)] = rgb;
  }
  faceColorCache.set(palette, table);
  return table;
}

/** Wrap mesher output in a BufferGeometry — the only three.js work left on
 * the frame thread for an off-thread build. */
export function geometryFromVoxelMesh(data: VoxelMeshData): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(data.positions, 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(data.normals, 3));
  geometry.setAttribute("color", new THREE.BufferAttribute(data.colors, 3));
  geometry.setIndex(new THREE.BufferAttribute(data.index, 1));
  return geometry;
}

export interface VoxelChunkSpec {
  cx: number;
  cz: number;
  chunkSize: number;
  minY: number;
  height: number;
  voxelSize: number;
}

/**
 * Voxel mesh for one chunk column, built synchronously on the calling
 * thread. Samples the provider once into a padded buffer (1-voxel border)
 * so faces at chunk edges cull against the neighbor chunk's real blocks —
 * no seams, no double walls — then greedy-meshes it (./voxel-core). The
 * off-thread path (@react-native-three/fiber/voxel-offload) runs the same
 * core on a worklet runtime instead.
 */
export function buildVoxelChunkGeometry(
  provider: VoxelProvider,
  spec: VoxelChunkSpec,
  palette: Record<number, BlockDef> = DEFAULT_PALETTE,
): THREE.BufferGeometry | null {
  const { cx, cz, chunkSize, minY, height, voxelSize } = spec;
  const sx = chunkSize + 2;
  const sy = height + 2;
  const blocks = new Uint8Array(sx * sy * sx);

  const baseX = cx * chunkSize;
  const baseZ = cz * chunkSize;
  if (provider.fillChunk) {
    provider.fillChunk(baseX - 1, minY - 1, baseZ - 1, sx, sy, sx, blocks);
  } else {
    const column = new Uint8Array(sy);
    for (let lz = 0; lz < sx; lz++) {
      for (let lx = 0; lx < sx; lx++) {
        const wx = baseX + lx - 1;
        const wz = baseZ + lz - 1;
        if (provider.columnAt) {
          provider.columnAt(wx, wz, minY - 1, sy, column);
        } else {
          for (let ly = 0; ly < sy; ly++) column[ly] = provider.blockAt(wx, minY + ly - 1, wz);
        }
        const base = lz * sy * sx + lx;
        for (let ly = 0; ly < sy; ly++) blocks[base + ly * sx] = column[ly];
      }
    }
  }

  const mesh = meshVoxelChunk(
    blocks,
    chunkSize,
    minY,
    height,
    voxelSize,
    baseX,
    baseZ,
    paletteFaceColors(palette),
  );
  return mesh ? geometryFromVoxelMesh(mesh) : null;
}

// ── Off-thread builds: wired by @react-native-three/fiber/voxel-offload ─────

export type VoxelChunkBuilder = (
  req: VoxelBuildRequest,
  /** Polled before dispatch: false lets a queued build for an unmounted
   * chunk be dropped without touching the worklet runtime. */
  isLive?: () => boolean,
) => Promise<VoxelMeshData | null>;

let chunkBuilder: VoxelChunkBuilder | null = null;

/** Registered by the voxel-offload subpath entry once a worklet runtime
 * exists (call enableVoxelOffload() before the first VoxelWorld mounts).
 * Chunks whose provider carries a workletSpec then build off the frame
 * thread; everything else keeps the synchronous path. */
export function registerVoxelChunkBuilder(builder: VoxelChunkBuilder | null): void {
  chunkBuilder = builder;
}

interface VoxelChunkProps {
  descriptor: ChunkDescriptor;
  provider: VoxelProvider;
  edits?: VoxelEditStore;
  chunkSize: number;
  minY: number;
  height: number;
  voxelSize: number;
  palette: Record<number, BlockDef>;
  material: THREE.Material;
  onPointerDown?: (event: ThreeEvent<PointerEvent>) => void;
}

function VoxelChunk({
  descriptor,
  provider,
  edits,
  chunkSize,
  minY,
  height,
  voxelSize,
  palette,
  material,
  onPointerDown,
}: VoxelChunkProps) {
  const { cx, cz } = descriptor;
  const gen = provider.workletSpec;
  const builder = gen ? chunkBuilder : null;

  // Synchronous path: no builder registered (web, offload not enabled) or
  // the provider can't describe itself as plain data.
  const syncGeometry = useMemo(() => {
    if (builder) return null;
    const t0 = performance.now();
    const g = buildVoxelChunkGeometry(
      provider,
      { cx, cz, chunkSize, minY, height, voxelSize },
      palette,
    );
    const dt = performance.now() - t0;
    const stats = ((globalThis as Record<string, unknown>).__voxelBuild ??= { n: 0, ms: 0 }) as {
      n: number;
      ms: number;
    };
    stats.n += 1;
    stats.ms += dt;
    return g;
  }, [builder, provider, cx, cz, chunkSize, minY, height, voxelSize, palette]);

  // Off-thread path: the whole fill+mesh runs on the worklet runtime; this
  // thread only wraps the returned typed arrays in a BufferGeometry. The
  // chunk appears a beat later — the streaming grid already tolerates that.
  const [builtGeometry, setBuiltGeometry] = useState<THREE.BufferGeometry | null>(null);
  useEffect(() => {
    if (!builder || !gen) return;
    let alive = true;
    const t0 = performance.now();
    const baseX = cx * chunkSize;
    const baseZ = cz * chunkSize;
    builder(
      {
        cx,
        cz,
        chunkSize,
        minY,
        height,
        voxelSize,
        gen,
        edits: edits?.editsInRegion(baseX - 1, baseX + chunkSize, baseZ - 1, baseZ + chunkSize),
        faceColors: paletteFaceColors(palette),
      },
      () => alive,
    )
      .then((data) => {
        if (!alive) return;
        const stats = ((globalThis as Record<string, unknown>).__voxelBuildAsync ??= {
          n: 0,
          skipped: 0,
          wallMs: 0,
          fillMs: 0,
          meshMs: 0,
        }) as { n: number; skipped: number; wallMs: number; fillMs: number; meshMs: number };
        if (data) {
          stats.n += 1;
          stats.wallMs += performance.now() - t0;
          stats.fillMs += data.fillMs;
          stats.meshMs += data.meshMs;
        } else {
          stats.skipped += 1;
        }
        setBuiltGeometry(data ? geometryFromVoxelMesh(data) : null);
      })
      .catch((error: unknown) => {
        if (!alive) return;
        // A failed off-thread build falls back to the synchronous path
        // rather than leaving a hole in the world.
        console.warn("[voxels] off-thread chunk build failed; building on JS thread", error);
        setBuiltGeometry(
          buildVoxelChunkGeometry(provider, { cx, cz, chunkSize, minY, height, voxelSize }, palette),
        );
      });
    return () => {
      alive = false;
    };
  }, [builder, gen, provider, edits, cx, cz, chunkSize, minY, height, voxelSize, palette]);

  const geometry = syncGeometry ?? builtGeometry;
  useEffect(() => () => geometry?.dispose(), [geometry]);
  useEffect(() => {
    const g = globalThis as unknown as Record<string, number>;
    g.__voxelMounts = (g.__voxelMounts ?? 0) + 1;
  }, []);
  if (!geometry) return null;
  return <mesh geometry={geometry} material={material} onPointerDown={onPointerDown} />;
}

export interface VoxelWorldProps {
  provider?: VoxelProvider;
  getFocus: () => { x: number; z: number };
  /** Player edits overlaying the seeded world. Chunks remesh on change.
   * Construct with the SAME chunkSize as this world. */
  edits?: VoxelEditStore;
  /** Pointer events on chunk meshes (mine/place — see ThreeEvent point +
   * face.normal). */
  onVoxelPointerDown?: (event: ThreeEvent<PointerEvent>) => void;
  /** Blocks per chunk edge (default 32). */
  chunkSize?: number;
  /** Vertical voxel range of the world (default -16..48). */
  minY?: number;
  height?: number;
  /** World meters per voxel (default 1). */
  voxelSize?: number;
  radius?: number;
  budget?: number;
  palette?: Record<number, BlockDef>;
}

/** An infinite voxel world streamed on the shared chunk grid. */
export function VoxelWorld({
  provider,
  getFocus,
  edits,
  onVoxelPointerDown,
  chunkSize = 32,
  minY = -16,
  height = 64,
  voxelSize = 1,
  radius = 5,
  budget = 1,
  palette = DEFAULT_PALETTE,
}: VoxelWorldProps) {
  const base = useMemo(() => provider ?? new HeightfieldVoxelProvider(), [provider]);
  const source = useMemo(
    () => (edits ? new EditedVoxelProvider(base, edits) : base),
    [base, edits],
  );

  // Edit-driven remesh: bump a per-chunk version; the version lives in the
  // React KEY, so an edited chunk REMOUNTS with fresh geometry. Swapping
  // geometry on a live mesh corrupts WebGPU bindings (catalog #41).
  const [versions, setVersions] = useState<ReadonlyMap<string, number>>(new Map());
  useEffect(() => {
    if (!edits) return;
    return edits.subscribe((chunkKeys) => {
      setVersions((prev) => {
        const next = new Map(prev);
        for (const key of chunkKeys) next.set(key, (next.get(key) ?? 0) + 1);
        return next;
      });
    });
  }, [edits]);

  // Voxel LOD needs real simplification (a later mesher); one tier for now.
  const chunks = useChunkGrid({
    chunkSize: chunkSize * voxelSize,
    radius,
    physicsRadius: 0,
    tiers: [radius + 2],
    budget,
    getFocus,
  });

  const material = useMemo(
    () => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 }),
    [],
  );
  useEffect(() => () => material.dispose(), [material]);

  return (
    <>
      {chunks.map((descriptor) => (
        <VoxelChunk
          key={`${descriptor.key}:v${versions.get(descriptor.key) ?? 0}`}
          descriptor={descriptor}
          provider={source}
          edits={edits}
          chunkSize={chunkSize}
          minY={minY}
          height={height}
          voxelSize={voxelSize}
          palette={palette}
          material={material}
          onPointerDown={onVoxelPointerDown}
        />
      ))}
    </>
  );
}
