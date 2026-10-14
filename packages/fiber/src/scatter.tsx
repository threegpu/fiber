import * as THREE from "three";
// Node material class lives on the webgpu entry; metro's withThreeFiber
// resolves "three" there too, so both specifiers are one module at runtime.
import {
  MeshStandardNodeMaterial,
  type Node,
  type WebGPURenderer,
} from "three/webgpu";
import {
  attribute,
  cameraViewMatrix,
  Fn,
  mix,
  modelWorldMatrix,
  normalView,
  positionView,
  uniform,
  varying,
  vec3,
  vec4,
} from "three/tsl";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useThree } from "@react-three/fiber";
import { useChunkGrid, tierForRing, type ChunkDescriptor } from "./chunks";
import { useInstanceCapacity } from "./instance-capacity";
import { type HeightProvider } from "./noise";
import { useChannel, useOptionalRegistry } from "./plugin";
import { planetFrame } from "./planet";
import { mix32, mulberry32 } from "./detmath";
import { poissonRadius } from "./poisson";
import { PoolCache, tiledPool } from "./poisson-tiling";
import {
  bladeColorNode,
  currentInstanceMatrixNode,
  grassUpViewNode,
  GrassLightingModel,
} from "./grass-shading";
import { windFoliagePositionNode, type WindBus } from "./wind";
import { ScatterImpostorCache, scatterImpostorRecipeKey, type ScatterImpostor } from "./scatter-impostor";

/** First flat Scatter tier drawn as an impostor for opted-in species. */
export const SCATTER_IMPOSTOR_TIER = 1;

// Scatter system: dense instanced vegetation (or rocks, or debris) placed on a
// HeightProvider. Provider-agnostic like <Terrain> — the height field decides
// where the ground is, this decides what stands on it.
//
// Techniques here (tile-partitioned instancing, alpha-test foliage, cross-quad
// leaf cards) were learned from StarKnightt/jungle-trail (MIT), which reaches
// convincing jungle density with zero external art assets. Reimplemented from
// the ideas for our WebGPU path; no code copied.
//
// THE CENTRAL DECISION — one InstancedMesh PER (species, chunk), never one per
// species. An InstancedMesh is culled as a single object against its own
// bounding volume: make it span the world and it never leaves the frustum, so
// every instance is submitted every frame no matter where the camera looks.
// Partitioning by chunk means a forest behind you costs nothing. This is the
// difference between instancing that helps and instancing that only looks like
// it should.

/** A kind of thing to scatter. Geometry + material are yours; the rest is placement. */
export interface ScatterSpecies {
  /** Stable identity. Also salts the RNG, so renaming a species reshuffles it. */
  name: string;
  geometry: THREE.BufferGeometry;
  /** One material, or an array matched to the geometry's bark/leaf groups. */
  material: THREE.Material | THREE.Material[];
  /** Instances per chunk at tier 0, before slope/height rejection. */
  density: number;
  /**
   * Highest LOD tier that still renders this species. Ground clutter (litter,
   * sprigs) should be 0 — it is invisible at range and it is most of the
   * instance count. Trees want the full range.
   */
  maxTier?: number;
  /**
   * Flat Scatter only: bake this near mesh once per visual recipe and draw
   * full-density impostors from SCATTER_IMPOSTOR_TIER. Requires tilt=0 and
   * positive uniform scale (including the Scatter's parents). Keep geometry
   * and materials stable; replace them or mark material.needsUpdate to rebake.
   * Wind is captured as a static snapshot. SphereScatter ignores this option.
   */
  impostor?: boolean;
  /** Uniform scale range, [min, max]. Default [1, 1]. */
  scale?: [number, number];
  /** Max ground slope that still accepts an instance (rise/run). Default 1e9. */
  slopeMax?: number;
  /** World height band this species lives in. Default unbounded. */
  heightRange?: [number, number];
  /** Random lean off vertical, radians. Default 0. Sells hand-placed-ness. */
  tilt?: number;
}

/** Salt so two species in the same chunk never draw the same sequence. */
function speciesSalt(name: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) {
    h = Math.imul(h ^ name.charCodeAt(i), 0x01000193);
  }
  return h >>> 0;
}

// One pool memo per (species name, density, domain): exactly what a cell's
// pool depends on, so a stale entry is impossible. The domain is the seed
// formula's namespace — "flat" for chunks, "face:N" for a cube face — because
// flat chunk (x, z) and sphere cell (N, x, z) are different pools under the
// same cell key, and sharing one map hands the second caller the first one's
// points. Each cache is bounded; the map of caches is as big as the set of
// species ever placed, which is authored.
const poolCaches = new Map<string, PoolCache>();
function poolCache(name: string, density: number, domain: string): PoolCache {
  const key = `${name}|${density}|${domain}`;
  let cache = poolCaches.get(key);
  if (!cache) poolCaches.set(key, (cache = new PoolCache()));
  return cache;
}

/**
 * Ground slope from provider finite differences — same approach <Terrain> uses
 * for normals, at a fixed epsilon so it does not change with chunk resolution.
 */
function slopeAt(provider: HeightProvider, x: number, z: number, eps = 0.5): number {
  const dhdx = (provider.heightAt(x + eps, z) - provider.heightAt(x - eps, z)) / (2 * eps);
  const dhdz = (provider.heightAt(x, z + eps) - provider.heightAt(x, z - eps)) / (2 * eps);
  return Math.hypot(dhdx, dhdz);
}

/**
 * Placement for one (species, chunk). Deterministic: the seed is a hash of the
 * chunk coords and the species name only — NOT of the tier. A chunk changing
 * LOD must not reshuffle its plants, or the forest visibly reshuffles as you
 * walk. Tier truncates the sequence instead, so tier 1 is a strict subset of
 * tier 0 and dropping detail only ever removes plants.
 */
export function placeSpecies(
  species: ScatterSpecies,
  provider: HeightProvider,
  cx: number,
  cz: number,
  chunkSize: number,
  tier: number,
): THREE.Matrix4[] {
  const cellSeed = mix32(mix32(cx, cz), speciesSalt(species.name));
  const attempts = species.density;
  const keep = Math.max(0, attempts >> tier);
  if (keep === 0) return [];

  const [sMin, sMax] = species.scale ?? [1, 1];
  const slopeMax = species.slopeMax ?? 1e9;
  const [hMin, hMax] = species.heightRange ?? [-Infinity, Infinity];
  const tilt = species.tilt ?? 0;

  const out: THREE.Matrix4[] = [];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();

  // Blue-noise candidate pool over the unit cell (Bridson), shuffled so a
  // tier-truncated prefix stays spatially uniform — generation order clumps.
  // Stream A seeds only the sampler; per-point attributes come off an
  // index-keyed stream B below, so neither the pool size nor the tier can shift
  // a surviving plant. Tier truncates the same ordered candidate list, so tier N
  // stays a strict prefix-subset of tier 0. The pool is tiled: lower-phase
  // neighbours' pools obstruct this cell near the shared border, so the
  // min-distance holds ACROSS chunk seams too (poisson-tiling.ts).
  const pool = tiledPool(
    poolCache(species.name, attempts, "flat"),
    (x, z) => mix32(mix32(x, z), speciesSalt(species.name)),
    poissonRadius(attempts),
    cx,
    cz,
  );
  const tries = Math.min(attempts, pool.length);
  for (let i = 0; i < tries && out.length < keep; i++) {
    const [u, v] = pool[i];
    const x = (cx + u) * chunkSize;
    const z = (cz + v) * chunkSize;
    const attr = mulberry32(mix32(cellSeed, i));
    const yaw = attr() * Math.PI * 2;
    const s = sMin + attr() * (sMax - sMin);
    const tx = tilt * (attr() * 2 - 1);
    const tz = tilt * (attr() * 2 - 1);

    const y = provider.heightAt(x, z);
    if (y < hMin || y > hMax) continue;
    if (slopeMax < 1e9 && slopeAt(provider, x, z) > slopeMax) continue;

    e.set(tx, yaw, tz);
    q.setFromEuler(e);
    pos.set(x, y, z);
    scl.set(s, s, s);
    out.push(m.clone().compose(pos, q, scl));
  }
  return out;
}

interface ScatterChunkProps {
  descriptor: ChunkDescriptor;
  species: ScatterSpecies[];
  provider: HeightProvider;
  chunkSize: number;
  impostors: ScatterImpostorCache | null;
}

/**
 * One chunk's worth of every species. Mounted keyed by chunk only. A tier change
 * between two tiers that draw the same geometry (a plain species thinning, or one
 * impostor tier to another) updates the live InstancedMesh in place: its capacity
 * is fixed (see instance-capacity.ts), only `count` and the matrices change, and
 * three reads `object.count` fresh every draw. A change that swaps the GEOMETRY
 * (full mesh <-> impostor card) changes the batch's key below, so it remounts:
 * catalog #41, never swap geometry on a live mesh under WebGPU. Remounting on
 * every tier change instead made ~100 meshes a second while flying, each leaking
 * its buffers (three keeps an instance attribute until its geometry is disposed).
 */
function ScatterChunk({ descriptor, species, provider, chunkSize, impostors }: ScatterChunkProps) {
  const { cx, cz, tier } = descriptor;

  const batches = useMemo(
    () =>
      species
        .filter((s) => tier <= (s.maxTier ?? Infinity))
        // Opted-in trees keep identical placements/counts on BOTH sides of the
        // representation boundary. Other species retain their tier thinning.
        .map((s) => ({ species: s, matrices: placeSpecies(s, provider, cx, cz, chunkSize, s.impostor ? 0 : tier) }))
        .filter((b) => b.matrices.length > 0),
    [species, provider, cx, cz, chunkSize, tier],
  );

  return (
    <>
      {batches.map((b) => {
        const far = b.species.impostor && tier >= SCATTER_IMPOSTOR_TIER
          ? impostors?.peek(b.species) : undefined;
        // While baking, keep the full mesh. Readiness remounts the batch with a
        // different key; never replace geometry on a live WebGPU mesh.
        return far
          ? <ScatterImpostorBatch key={`${b.species.name}:impostor:${far.material.uuid}`} impostor={far} matrices={b.matrices} />
          : <ScatterBatch key={`${b.species.name}:mesh:${b.species.geometry.uuid}`} species={b.species} matrices={b.matrices} />;
      })}
    </>
  );
}

function ScatterImpostorBatch({ impostor, matrices }: {
  impostor: ScatterImpostor;
  matrices: THREE.Matrix4[];
}) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const capacity = useInstanceCapacity(matrices.length);
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    const matrix = new THREE.Matrix4();
    for (let i = 0; i < matrices.length; i++) {
      // P * T(baked centre) * S(padded extent). Preserve root, yaw and scale;
      // the local correction accounts for off-axis as well as raised centres.
      mesh.setMatrixAt(i, matrix.multiplyMatrices(matrices[i], impostor.localMatrix));
    }
    mesh.instanceMatrix.needsUpdate = true;
    // The owner holds the atlas/material/quad. This only dispatches the mesh's 'dispose' event: three's WebGPU
    // backend has no listener for it on an object (only geometry and material dispose free anything there), and it
    // runs on every `matrices` change, which is harmless.
    return () => mesh.dispose();
  }, [impostor, matrices]);

  return <instancedMesh ref={ref}
    args={[impostor.geometry, impostor.material, capacity]} count={matrices.length}
    frustumCulled={false} dispose={null} receiveShadow />;
}

function ScatterBatch({
  species,
  matrices,
}: {
  species: ScatterSpecies;
  matrices: THREE.Matrix4[];
}) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const capacity = useInstanceCapacity(matrices.length);

  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    for (let i = 0; i < matrices.length; i++) mesh.setMatrixAt(i, matrices[i]);
    mesh.instanceMatrix.needsUpdate = true;
    // Without this the bounding volume is the geometry's, centred at the origin
    // — the mesh would cull as if it were one plant at world zero, which either
    // pops the whole chunk out or (worse) keeps it in forever.
    mesh.computeBoundingSphere();
  }, [matrices]);

  return (
    <instancedMesh
      ref={ref}
      args={[species.geometry, species.material, capacity]}
      count={matrices.length}
      castShadow
      receiveShadow
    />
  );
}

export interface ScatterProps {
  species: ScatterSpecies[];
  /**
   * The height field to stand plants on. OPTIONAL: omit it inside a
   * <PluginScope> and scatter consumes the `height` channel (terrain, planet,
   * whatever provides it). An explicit prop always wins — pass it to pin a
   * specific field, or to run standalone with no scope.
   */
  provider?: HeightProvider;
  /** World-space position the scatter follows. Same contract as useChunkGrid. */
  getFocus: () => { x: number; z: number };
  /** Chunk edge in meters. Match <Terrain> to keep the two grids in step. */
  chunkSize?: number;
  /** Chebyshev radius of chunks kept populated. */
  radius?: number;
  /** Ring boundaries for LOD tiers — see useChunkGrid. */
  tiers?: number[];
  /** Max chunks populated per frame; placement is synchronous, so keep it low. */
  budget?: number;
}

/**
 * <Scatter>: streams instanced vegetation around a moving focus.
 *
 * The height field comes from the `provider` prop, or — when it is omitted
 * inside a <PluginScope> — from the `height` channel. An explicit prop wins, so
 * every existing caller is unchanged; a scoped caller can drop the prop and
 * compose with whatever terrain publishes.
 */
export function Scatter({ provider, ...rest }: ScatterProps) {
  // useOptionalRegistry is one useContext — safe to call unconditionally, and
  // it lets a scopeless <Scatter> without a provider fail with a clear message
  // instead of useChannel's generic throw.
  const registry = useOptionalRegistry();
  if (provider) return <ScatterStreaming provider={provider} {...rest} />;
  if (!registry) {
    throw new Error(
      "[@react-native-three/fiber] <Scatter> needs a `provider` prop, or a " +
        "`height` channel from a <PluginScope>.",
    );
  }
  return <ScatterFromChannel {...rest} />;
}

// Consumes the height channel and adapts it to a HeightProvider. Only mounted
// when a registry is in scope (the dispatcher checked), so useChannel is safe.
// Until a provider registers, the channel is null and scatter draws nothing —
// it fills in the frame terrain mounts.
function ScatterFromChannel(props: Omit<ScatterProps, "provider">) {
  const channel = useChannel("height");
  const cpu = channel?.cpu;
  const provider = useMemo<HeightProvider | null>(
    () => (cpu ? { heightAt: (x, z) => cpu(x, z) as number } : null),
    [cpu],
  );
  if (!provider) return null;
  return <ScatterStreaming provider={provider} {...props} />;
}

/**
 * Reuses useChunkGrid, so tiles, LOD tiers, unload hysteresis and the per-frame
 * mount budget are all shared with terrain streaming rather than reinvented.
 */
function ScatterStreaming({
  species,
  provider,
  getFocus,
  chunkSize = 64,
  radius = 4,
  tiers = [1, 3],
  budget = 1,
}: ScatterProps & { provider: HeightProvider }) {
  const chunks = useChunkGrid({ chunkSize, radius, tiers, budget, getFocus });
  const renderer = useThree((state) => state.gl) as unknown as WebGPURenderer;
  const [cache, setCache] = useState<ScatterImpostorCache | null>(null);
  const [, setReadyVersion] = useState(0);
  const impostors = cache?.renderer === renderer ? cache : null;
  // Material.needsUpdate changes its recipe even if the species array is stable.
  const recipes = JSON.stringify(species.filter((s) => s.impostor).map(scatterImpostorRecipeKey));

  useEffect(() => {
    const owner = new ScatterImpostorCache(renderer);
    setCache(owner);
    return () => owner.dispose();
  }, [renderer]);

  useEffect(() => {
    if (!impostors) return;
    let cancelled = false;
    const enabled = species.filter((s) => s.impostor);
    impostors.retain(enabled);
    for (const s of enabled) {
      void impostors.request(s).then((result) => {
        if (!cancelled && result) setReadyVersion((version) => version + 1);
      }).catch((error: unknown) => {
        if (!cancelled) warnOnce(`impostor:${s.name}:${String(error)}`,
          `[@react-native-three/fiber] Impostor bake failed for ${s.name}; keeping meshes: ${String(error)}`);
      });
    }
    return () => { cancelled = true; };
  }, [impostors, species, recipes]);

  for (const s of species) {
    if (s.impostor && ((s.tilt ?? 0) !== 0 || s.scale?.some((v) => !Number.isFinite(v) || v <= 0))) {
      throw new Error(`[@react-native-three/fiber] Impostor species ${s.name} requires tilt=0 and positive uniform scale.`);
    }
  }

  return (
    <>
      {chunks.map((c) => (
        <ScatterChunk
          // Not the tier: see ScatterChunk. The batch keys inside it carry the
          // geometry, which is what must remount.
          key={c.key}
          descriptor={c}
          species={species}
          provider={provider}
          chunkSize={chunkSize}
          impostors={impostors}
        />
      ))}
    </>
  );
}

// ── The same four disciplines, on a sphere ───────────────────────────────────
//
// EVERYTHING ABOVE IS FLAT. `placeSpecies` scatters (x, z) over a 2D
// HeightProvider, and there is no honest way to bend that onto a planet: a world
// with a radius has no global (x, z), the ground under your feet tilts as you
// walk, and "up" is a different direction at every plant. So this is a second
// placement system rather than a parameter on the first — and the four things
// worth keeping are kept, deliberately and by name:
//
//   1. ONE InstancedMesh PER (species, CELL), never one per species. Same
//      argument as the CENTRAL DECISION at the top of this file: an instanced
//      mesh is culled as one object, so a forest that spans the planet never
//      leaves the frustum.
//   2. TIER TRUNCATION, where tier N is a strict SUBSET of tier 0. Dropping
//      detail only ever removes plants.
//   3. THE SEED IS HASHED FROM (cell, species name) AND NOT FROM THE TIER, so a
//      cell changing LOD keeps the plants it had.
//   4. SLOPE AND HEIGHT REJECTION AT PLACEMENT TIME, not afterwards.
//
// WHAT IS NEW, and it is the point of the whole item: WHICH species grow is
// asked PER PLACEMENT rather than declared once for the world. A planet has a
// rainforest at its equator and bare ice at its pole, and the caller answers
// that question — this file never learns what a biome is.

/** The radial field a planet's surface is made of. The flat path's
 *  `HeightProvider` answers "how high is the ground at (x, z)"; this answers the
 *  same question in the only terms a sphere has, a direction from the centre. */
export interface SphereProvider {
  /** Planet radius in metres — what `heightAt` is measured above. */
  radius: number;
  /** Radial displacement above `radius` at a UNIT direction. Three scalars
   *  rather than a vector because this is called several times per placement
   *  attempt and an allocation there is a per-plant allocation. */
  heightAt(x: number, y: number, z: number): number;
}

/**
 * WHICH SPECIES GROW AT A POINT — the question a planet has and a flat world
 * does not, handed back to the caller.
 *
 * Called ONCE PER PLACEMENT ATTEMPT, so it must be cheap and it must be
 * memoized: a `ScatterSpecies` owns a geometry, materials and textures, and
 * building one per attempt would allocate a forest's worth of GPU resources to
 * place a single tuft. The contract is that repeated calls describing the same
 * place return the SAME array, so the caller keeps one list per biome and hands
 * back a reference.
 *
 * `height` is the radial displacement at `direction`, already computed — passed
 * so the answer can depend on altitude without sampling the field twice.
 */
export type SphereSpeciesResolver = (
  x: number,
  y: number,
  z: number,
  height: number,
) => readonly ScatterSpecies[];

/**
 * A cell of the GLOBAL scatter grid.
 *
 * Global is the whole design. A grid defined relative to where you are standing
 * reshuffles every plant as you walk, which is discipline 3 lost through the
 * back door — so a cell is a property of the PLANET, addressed the way the
 * cube-sphere addresses everything: the dominant axis picks a face, and the
 * other two coordinates divided by it give a position on that face. Any point on
 * the sphere lands in exactly one cell, from any direction of approach, forever.
 *
 * THE HONEST LIMIT: cells are square in the face's projected coordinates, not on
 * the sphere. Gnomonic projection stretches by up to sqrt(3) from a face centre
 * to its corner, so a cell there covers about 1.7x the area and its plants are
 * that much sparser. That is the same distortion the cube-sphere mesh itself
 * carries, which means the scatter is stretched exactly where the ground is —
 * visible as density, invisible as a seam.
 */
export interface SphereCell {
  /** Which cube face: +X, -X, +Y, -Y, +Z, -Z as 0..5. */
  face: number;
  /** Cell coordinates within that face. */
  ci: number;
  cj: number;
  /** Distance from the focus in cells — fractional, since the grid is walked in
   *  half cells. Only this depends on where the viewer is. */
  ring: number;
  /** LOD tier, from `ring`. NOT part of the seed; see discipline 3. */
  tier: number;
  /** Stable identity: "face:ci:cj". */
  key: string;
}

/** One (species, cell) batch: the matrices for a single InstancedMesh, measured
 *  from `origin` — the surface point at the cell's own centre.
 *
 *  CELL-RELATIVE FOR THE REASON `SurfacePatch` IS: at planet scale an absolute
 *  float32 position quantizes to about half a metre, so a forest written in
 *  absolutes lands on a lattice and every plant in a cell shares a few values.
 *  The mesh carrying these sits at `origin`. */
export interface SphereBatch {
  species: ScatterSpecies;
  cell: SphereCell;
  origin: readonly [number, number, number];
  matrices: THREE.Matrix4[];
}

/** How many cells out the grid may reach from its focus, whatever the numbers
 *  ask for. A metre-wide cell on a planet-sized world is 4e6 rings, and the
 *  enumeration below is quadratic in this — a hang wearing the costume of a
 *  parameter, the same refusal `MAX_PLANT_SEGMENTS` makes. 24 rings is a 49x49
 *  neighbourhood, which is already more cells than any patch draws. */
const MAX_SPHERE_RINGS = 24;

/** Warn once per distinct message, because the callers here are memos: a
 *  warning on every rebuild would be a second performance bug wearing the
 *  costume of a diagnostic. Deliberately not `silenceDeprecatedThreeWarnings`'s
 *  console hook — that one exists to SUPPRESS three's own noise, and routing a
 *  library warning through a suppressor is how it ends up suppressed. */
const warned = new Set<string>();
function warnOnce(key: string, message: string): void {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(message);
}

function normalize3(x: number, y: number, z: number): [number, number, number] {
  const length = Math.sqrt(x * x + y * y + z * z) || 1;
  return [x / length, y / length, z / length];
}

/**
 * The cell a direction falls in. The inverse of `cellDirection`, and the two
 * must stay exact inverses or a cell's plants sit in its neighbour.
 */
export function cellAt(step: number, x: number, y: number, z: number): { face: number; ci: number; cj: number } {
  const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
  let face: number, u: number, v: number;
  if (ax >= ay && ax >= az) {
    face = x > 0 ? 0 : 1;
    u = y / ax; v = z / ax;
  } else if (ay >= az) {
    face = y > 0 ? 2 : 3;
    u = z / ay; v = x / ay;
  } else {
    face = z > 0 ? 4 : 5;
    u = x / az; v = y / az;
  }
  return { face, ci: Math.floor(u / step), cj: Math.floor(v / step) };
}

/** The unit direction at face coordinates (u, v). Exact inverse of `cellAt`. */
export function cellDirection(face: number, u: number, v: number): [number, number, number] {
  switch (face) {
    case 0: return normalize3(1, u, v);
    case 1: return normalize3(-1, u, v);
    case 2: return normalize3(v, 1, u);
    case 3: return normalize3(v, -1, u);
    case 4: return normalize3(u, v, 1);
    default: return normalize3(u, v, -1);
  }
}

/**
 * The cells around a focus direction, with their LOD tiers.
 *
 * WALKED IN THE TANGENT PLANE AND DEDUPED BY CANONICAL CELL, which is what makes
 * this work across a cube face edge without any edge handling at all. The walk
 * only proposes directions; each proposal is then asked which cell it is in, and
 * a cell that answers twice keeps its CLOSEST ring. So a patch straddling a face
 * boundary picks up cells from both faces, each still addressed in its own
 * face's coordinates, and nothing has to know a boundary was crossed.
 *
 * The walk steps in HALF cells because of the gnomonic stretch named on
 * `SphereCell`: a whole-cell step near a face corner can skip a cell entirely,
 * and a hole in a forest is more visible than a doubled proposal is expensive.
 */
export function sphereCells(
  centre: readonly [number, number, number],
  radius: number,
  extent: number,
  cellSize: number,
  tiers: number[],
): SphereCell[] {
  if (!(radius > 0) || !(cellSize > 0) || !(extent > 0)) return [];
  const step = cellSize / radius;
  const half = extent / 2 / radius;
  const wanted = Math.max(1, Math.ceil(half / step));
  const rings = Math.min(MAX_SPHERE_RINGS, wanted);
  // SAY SO WHEN THE FOREST STOPS SHORT. Truncating silently is the shape that
  // cannot be allowed: at radius 100000 with a 4000 m eye — both authorable —
  // the grid reaches 1,536 m across a 71 km patch, so the scatter covers 0.2%
  // of the drawn ground and ends in a hard circle, with no error anywhere. A
  // person sees a small round wood on an empty world and has no way to learn
  // why. The cap itself stays (it is quadratic work, and the refusal is the
  // point), but a refusal that does not announce itself is indistinguishable
  // from a bug in the caller's own numbers.
  if (wanted > MAX_SPHERE_RINGS) {
    warnOnce(
      `sphere-scatter-reach:${cellSize}`,
      `<SphereScatter>: extent ${Math.round(extent)} m needs ${wanted} rings of ` +
        `${cellSize} m cells but the grid caps at ${MAX_SPHERE_RINGS}, so plants stop ` +
        `${Math.round(rings * cellSize)} m out and the rest of the ground is bare. ` +
        `Raise cellSize, or scatter a smaller extent.`,
    );
  }
  const { up, east, north } = planetFrame(centre);

  const found = new Map<string, SphereCell>();
  for (let j = -2 * rings; j <= 2 * rings; j++) {
    for (let i = -2 * rings; i <= 2 * rings; i++) {
      const e = (i / 2) * step;
      const n = (j / 2) * step;
      const [x, y, z] = normalize3(
        up[0] + east[0] * e + north[0] * n,
        up[1] + east[1] * e + north[1] * n,
        up[2] + east[2] * e + north[2] * n,
      );
      const { face, ci, cj } = cellAt(step, x, y, z);
      const ring = Math.max(Math.abs(i), Math.abs(j)) / 2;
      const key = `${face}:${ci}:${cj}`;
      const existing = found.get(key);
      if (existing && existing.ring <= ring) continue;
      found.set(key, { face, ci, cj, ring, tier: tierForRing(ring, tiers), key });
    }
  }
  return Array.from(found.values());
}

/** Ground slope at a direction, from field finite differences along the local
 *  east and north — the spherical twin of `slopeAt`, in the same units (rise
 *  over run, metres per metre) so a species' `slopeMax` means one thing on both
 *  paths. The offsets are angular, since a metre is an angle here. */
function sphereSlopeAt(
  provider: SphereProvider,
  direction: readonly [number, number, number],
  eps = 0.5,
): number {
  const { east, north } = planetFrame(direction);
  const angle = eps / provider.radius;
  const sample = (ax: readonly [number, number, number], sign: number) => {
    const [x, y, z] = normalize3(
      direction[0] + ax[0] * angle * sign,
      direction[1] + ax[1] * angle * sign,
      direction[2] + ax[2] * angle * sign,
    );
    return provider.heightAt(x, y, z);
  };
  const eastSlope = (sample(east, 1) - sample(east, -1)) / (2 * eps);
  const northSlope = (sample(north, 1) - sample(north, -1)) / (2 * eps);
  return Math.hypot(eastSlope, northSlope);
}

/**
 * Place every species that grows in ONE cell.
 *
 * Pure, and exported so the whole placement can be checked without a renderer —
 * where a plant sits, which way it stands, what grows where, and that a tier is
 * a subset. That is the only kind of check this deserves: the picture cannot say
 * whether a trunk is a metre into the rock.
 *
 * THE CANDIDATE SET IS THE UNION OVER FIVE POINTS — the cell's centre and its
 * four corners — and then every drawn placement is asked again at its OWN point.
 * The union is what lets a species that only reaches into one corner of a cell
 * appear at all; the per-placement question is what keeps the boundary exact
 * rather than square. Asking only at the centre quantizes every biome edge to
 * the cell grid, which on a coastline reads as pixel art.
 */
/**
 * THE GROUND THERE IS. A surface patch is a square of tangent plane `extent`
 * wide, and it is the ONLY ground a planet document draws — so a plant outside
 * it stands on nothing, in plain view, floating over the edge of the world.
 *
 * The cell grid cannot avoid overhanging it: cells are global and square in
 * face coordinates, the patch is square in the tangent plane of wherever you
 * happen to stand, and the two only line up by accident. Measured on the
 * seeded surface lab — a 92 m patch under a 3x3 grid of 64 m cells — the grid
 * covers 192 m, so four fifths of the scatter would have been in the air.
 *
 * Clipping here rather than shrinking the cells keeps `density` meaning exactly
 * what it means on the flat path: instances per cell, per tier 0.
 *
 * AT TIER 0 ONLY, and the earlier wording here claimed more than that. It said
 * "the areal density of a half-covered cell is the same as a full one's", full
 * stop, and that is false the moment a tier truncates. The loop stops at
 * `keep = attempts >> tier` SURVIVORS, not at `attempts` tries — so a clipped
 * cell simply draws further down its own sequence until it has filled the
 * quota, and reaches a density a whole cell does not. Measured at tier 2:
 * an interior cell keeps 512 / 256 / 128 across the three tiers while a clipped
 * cell keeps 66 / 66 / 66, which is up to 4x the areal density it should have.
 *
 * The prefix-subset discipline is untouched by this — tier N is still exactly
 * the first N survivors of tier 0's sequence, which is what stops a forest
 * reshuffling as you walk. Density is a DIFFERENT property, it is the one that
 * degrades, and no check in this file watches it. Unreachable in any shipped
 * document (the seeded surface lab's cells are all tier 0, where `keep` equals
 * `attempts` and the cap never binds); reachable above roughly 13 m of
 * `Camera.eyeHeight` on a 400 m planet, which is an authorable value. Filed.
 */
export interface ScatterFootprint {
  /** Unit direction at the patch's centre — the same one the patch was built on. */
  centre: readonly [number, number, number];
  /** Half the patch's tangent-plane width, in metres. */
  half: number;
}

export function placeSphereCell(
  cell: SphereCell,
  provider: SphereProvider,
  cellSize: number,
  speciesAt: SphereSpeciesResolver,
  footprint?: ScatterFootprint,
): SphereBatch[] {
  const step = cellSize / provider.radius;
  // A CELL IS CLIPPED TO ITS OWN FACE, and this is what makes the six grids
  // partition the sphere exactly once instead of overlapping along every cube
  // edge. A face covers |u| <= 1 and |v| <= 1; `step` does not generally divide
  // 1, so the last cell of a row hangs over the edge, and the part hanging over
  // belongs to the NEIGHBOURING face's own grid. Placing there anyway put 274 of
  // 8386 instances outside the cell that drew them and doubled the density along
  // every seam — measured, not feared; it is what section 1C of the fixture
  // caught. Attempts stay uniform over the whole cell rectangle and only the
  // in-face ones survive, so a clipped cell keeps its share of the density
  // rather than concentrating it.
  // WHEN THIS IS THE ONLY CLIP, and when it is merely an early-out — the
  // distinction the earlier comment here missed entirely.
  //
  // `footprint` is OPTIONAL, and `placeSphereCell(cell, provider, size, at)` is
  // a legal call: the library's own grid with no patch to stand on. In THAT
  // shape this is the only thing keeping the six face grids a partition of the
  // sphere, and deleting it puts 274 of 8,386 instances outside the cell that
  // drew them with the density doubled along every cube seam.
  //
  // With a footprint tighter than the face — which is every shape the renderer
  // uses — it is REDUNDANT: over 254,016 samples of a real patch it rejects
  // 17,766 placements and not one of them would have survived `onPatch`. It
  // stays because it is two comparisons ahead of a field sample, and because
  // the no-footprint call is public surface. It is bound against the mutant in
  // the fixture's no-footprint section, which exists precisely because routing
  // every check through the production path left this with no signal at all.
  const insideFace = (u: number, v: number) => u >= -1 && u <= 1 && v >= -1 && v <= 1;
  const faceU = (u01: number) => (cell.ci + u01) * step;
  const faceV = (v01: number) => (cell.cj + v01) * step;
  const at = (u01: number, v01: number) => cellDirection(cell.face, faceU(u01), faceV(v01));
  // Clipped, for the same reason: the geometric centre of a cell hanging over
  // the face edge is not on this face, and neither the precision anchor nor the
  // species union should be read from a place this cell does not own.
  const clip = (n: number) => (n < -1 ? -1 : n > 1 ? 1 : n);
  const inFace = (u01: number, v01: number) =>
    cellDirection(cell.face, clip(faceU(u01)), clip(faceV(v01)));

  // The patch test, as the gnomonic inverse of how the patch was built: a
  // direction's tangent offset from the patch centre is its component along
  // east (and north) DIVIDED by its component along up. That division is what
  // makes it the same projection `surfacePatch` steps in, rather than a chord
  // that would clip short at the corners.
  const frame = footprint ? planetFrame(footprint.centre) : null;
  const halfAngle = footprint ? footprint.half / provider.radius : 0;
  const onPatch = (x: number, y: number, z: number) => {
    if (!frame) return true;
    const along = x * frame.up[0] + y * frame.up[1] + z * frame.up[2];
    if (along <= 0) return false; // the far side of the planet
    const east = (x * frame.east[0] + y * frame.east[1] + z * frame.east[2]) / along;
    const north = (x * frame.north[0] + y * frame.north[1] + z * frame.north[2]) / along;
    return Math.abs(east) <= halfAngle && Math.abs(north) <= halfAngle;
  };

  const centre = inFace(0.5, 0.5);
  const centreHeight = provider.heightAt(centre[0], centre[1], centre[2]);
  const origin: [number, number, number] = [
    centre[0] * (provider.radius + centreHeight),
    centre[1] * (provider.radius + centreHeight),
    centre[2] * (provider.radius + centreHeight),
  ];

  // The union, by name — two biomes reaching into one cell can name the same
  // species, and a species placed twice is a doubled forest.
  const candidates = new Map<string, ScatterSpecies>();
  for (const [u, v] of [[0.5, 0.5], [0, 0], [1, 0], [0, 1], [1, 1]] as const) {
    const [x, y, z] = inFace(u, v);
    for (const species of speciesAt(x, y, z, provider.heightAt(x, y, z))) {
      if (!candidates.has(species.name)) candidates.set(species.name, species);
    }
  }

  const batches: SphereBatch[] = [];
  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion();
  const local = new THREE.Quaternion();
  const euler = new THREE.Euler();
  const position = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const up = new THREE.Vector3();
  const Y = new THREE.Vector3(0, 1, 0);

  for (const species of candidates.values()) {
    if (cell.tier > (species.maxTier ?? Infinity)) continue;
    // Discipline 3: the cell and the species name, never the tier.
    const cellSeed = mix32(mix32(mix32(cell.face, cell.ci), cell.cj), speciesSalt(species.name));
    const attempts = species.density;
    const keep = Math.max(0, attempts >> cell.tier);
    if (keep === 0) continue;

    const [sMin, sMax] = species.scale ?? [1, 1];
    const slopeMax = species.slopeMax ?? 1e9;
    const [hMin, hMax] = species.heightRange ?? [-Infinity, Infinity];
    const tilt = species.tilt ?? 0;

    const matrices: THREE.Matrix4[] = [];
    // Blue-noise pool over the cell's (u,v), shuffled then truncated — same
    // model as the flat path. Stream A seeds the sampler; per-point attributes
    // come off an index-keyed stream B, so the pool size and tier shift nothing.
    // Discipline 2 holds: tier N is the first survivors of the same ordered list.
    // Min-distance is guaranteed in (u,v) space, across cell seams WITHIN a face
    // (the pool is tiled by poisson-tiling.ts); the cube→sphere map distorts it
    // up to ~2x toward a face corner, and the twelve cube-edge seams are not
    // tiled — a cross-face ghost would need a frame map on the accept path.
    const pool = tiledPool(
      poolCache(species.name, attempts, `face:${cell.face}`),
      (ci, cj) => mix32(mix32(mix32(cell.face, ci), cj), speciesSalt(species.name)),
      poissonRadius(attempts),
      cell.ci,
      cell.cj,
    );
    const tries = Math.min(attempts, pool.length);
    for (let i = 0; i < tries && matrices.length < keep; i++) {
      const [u01, v01] = pool[i];
      const attr = mulberry32(mix32(cellSeed, i));
      const yaw = attr() * Math.PI * 2;
      const s = sMin + attr() * (sMax - sMin);
      const tx = tilt * (attr() * 2 - 1);
      const tz = tilt * (attr() * 2 - 1);

      // The clip comes first: it is two comparisons, and everything after it
      // costs a field sample or more.
      if (!insideFace(faceU(u01), faceV(v01))) continue;
      const direction = at(u01, v01);
      // Then the ground: no field sample is worth paying for a plant that would
      // stand in the air past the edge of the patch.
      if (!onPatch(direction[0], direction[1], direction[2])) continue;
      const height = provider.heightAt(direction[0], direction[1], direction[2]);
      // Discipline 4, in the same order the flat path rejects: the cheap test
      // first, the four extra field samples only for a species that asked.
      if (height < hMin || height > hMax) continue;
      if (slopeMax < 1e9 && sphereSlopeAt(provider, direction) > slopeMax) continue;
      // THE NEW QUESTION. A species drawn from the cell's union still has to be
      // one that grows at THIS point, or a rainforest bleeds a whole cell into
      // the desert beside it.
      let grows = false;
      for (const here of speciesAt(direction[0], direction[1], direction[2], height)) {
        if (here.name === species.name) { grows = true; break; }
      }
      if (!grows) continue;

      // Stand it on the ground and point it at the sky. The local rotation is
      // exactly the flat path's (tilt, yaw, tilt); the extra turn is what makes
      // the sphere a sphere — without it every plant on the planet grows
      // parallel to the world Y axis and only the ones near the north pole look
      // right.
      up.set(direction[0], direction[1], direction[2]);
      euler.set(tx, yaw, tz);
      local.setFromEuler(euler);
      quaternion.setFromUnitVectors(Y, up).multiply(local);
      const surface = provider.radius + height;
      position.set(
        direction[0] * surface - origin[0],
        direction[1] * surface - origin[1],
        direction[2] * surface - origin[2],
      );
      scale.set(s, s, s);
      matrices.push(matrix.clone().compose(position, quaternion, scale));
    }
    if (matrices.length > 0) batches.push({ species, cell, origin, matrices });
  }
  return batches;
}

export interface SphereScatterProps {
  provider: SphereProvider;
  /** Which species grow at a point. See `SphereSpeciesResolver` — memoize it. */
  speciesAt: SphereSpeciesResolver;
  /** The unit direction the scatter is centred on. Match the ground patch. */
  centre: readonly [number, number, number];
  /** Tangent-plane width of the scattered area, metres. Match the patch. */
  extent: number;
  /** Cell edge in metres. Sets how tight the dense ring is — the flat path's
   *  `chunkSize` by another name, and for the same reason it is 64 there. */
  cellSize?: number;
  /** Ring boundaries for LOD tiers — see useChunkGrid. */
  tiers?: number[];
}

/**
 * <SphereScatter>: instanced vegetation over one neighbourhood of a planet.
 *
 * NOT STREAMED, and that is a scope decision rather than an oversight. The
 * ground patch it stands on is not streamed either — one patch, keyed on the
 * document's lat/long, rebuilt when the document changes — because nothing can
 * yet walk across a planet. The cell grid underneath IS global and the seeds are
 * already independent of the focus, so the day locomotion lands, streaming is a
 * `useChunkGrid`-shaped addition here and not a rewrite of the placement.
 */
export function SphereScatter({
  provider,
  speciesAt,
  centre,
  extent,
  cellSize = 64,
  tiers = [1, 3],
}: SphereScatterProps) {
  // KEYED BY VALUE, not by identity, and this is load-bearing rather than tidy.
  // `centre` and `tiers` are array literals at most call sites, so a dep list
  // built from identities re-places the whole neighbourhood on EVERY render of
  // the owner — 62,796 attempts and 28 InstancedMeshes rebuilt for a camera
  // move. Measured before the fix on an iPhone 16 Pro: 0 fps, worst frame
  // 2,230 ms, the worst frame tracking exactly how long the screen took to
  // redraw after moving.
  //
  // `provider` and `speciesAt` stay identity-keyed because they cannot be
  // compared any other way — a function and a closure over a height field. The
  // contract is on the CALLER to memoize them, which is why
  // `SphereSpeciesResolver` says so twice.
  const shape = `${centre[0]},${centre[1]},${centre[2]}|${extent}|${cellSize}|${tiers.join(",")}`;
  const batches = useMemo(() => {
    const cells = sphereCells(centre, provider.radius, extent, cellSize, tiers);
    const footprint: ScatterFootprint = { centre, half: extent / 2 };
    return cells.flatMap((cell) => placeSphereCell(cell, provider, cellSize, speciesAt, footprint));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `shape` IS the
    // value-keyed dependency list for centre/extent/cellSize/tiers.
  }, [provider, speciesAt, shape]);

  return (
    <>
      {batches.map((b) => (
        <SphereBatchMesh
          // Tier in the key: a tier change REMOUNTS rather than resizing a live
          // InstancedMesh (catalog #41).
          key={`${b.cell.key}:${b.cell.tier}:${b.species.name}`}
          batch={b}
        />
      ))}
    </>
  );
}

function SphereBatchMesh({ batch }: { batch: SphereBatch }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const capacity = useInstanceCapacity(batch.matrices.length);

  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    for (let i = 0; i < batch.matrices.length; i++) mesh.setMatrixAt(i, batch.matrices[i]);
    mesh.instanceMatrix.needsUpdate = true;
    // Same reason as the flat path: without this the bounding volume is the
    // geometry's, centred on the object, and the cell culls as one plant.
    mesh.computeBoundingSphere();
  }, [batch]);

  return (
    <instancedMesh
      ref={ref}
      position={batch.origin as unknown as [number, number, number]}
      args={[batch.species.geometry, batch.species.material, capacity]}
      count={batch.matrices.length}
      castShadow
      receiveShadow
    />
  );
}

// ── Zero-asset foliage primitives ────────────────────────────────────────────

/**
 * Intersecting quads — the classic leaf-card cluster. Two or three planes
 * through the same axis read as volume from any angle for the price of 4-6
 * triangles, which is why every dense forest ever shipped is built from them.
 *
 * Origin sits at the base so instances can be dropped straight onto ground
 * height with no per-species offset.
 */
export function crossQuads(
  width = 1,
  height = 1,
  planes = 3,
): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < planes; i++) {
    const g = new THREE.PlaneGeometry(width, height);
    g.translate(0, height / 2, 0);
    g.rotateY((i * Math.PI) / planes);
    parts.push(g);
  }
  const merged = mergeGeometries(parts);
  parts.forEach((g) => g.dispose());
  // Root-to-tip flex for the wind: a card cluster bends linearly with height.
  bakeFlex(merged, (y) => y / height);
  return merged;
}

/**
 * A tuft of individual grass blades, rooted at the origin.
 *
 * Each blade has five vertex pairs along a seeded, outward-leaning spine. The
 * final pair meets at one point, but only one terminal triangle is indexed: a
 * zero-width tip therefore stays sharp without adding a zero-area face.
 */
export function bladeClump(
  height: number,
  seed: number,
  bladeCount = 14,
): THREE.BufferGeometry {
  const rows = 5;
  const number = (value: number, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) ? value : fallback;
  const clumpHeight = Math.max(1e-3, number(height, 1));
  // A public geometry builder needs a work bound: Infinity must not become an
  // unbounded loop, and thousands of blades would overflow the Uint16 merge.
  const count = Math.min(64, Math.max(1, Math.round(number(bladeCount, 14))));
  const rng = mulberry32(mix32(number(seed, 0), 0x6d2b79f5));
  const parts: THREE.BufferGeometry[] = [];
  const spacing = (Math.PI * 2) / count;

  for (let blade = 0; blade < count; blade++) {
    const bearing = blade * spacing + (rng() - 0.5) * spacing * 0.7;
    const outward = new THREE.Vector3(Math.cos(bearing), 0, Math.sin(bearing));
    // tangent × width points along `outward` for an upright blade.
    const widthDirection = new THREE.Vector3(-Math.sin(bearing), 0, Math.cos(bearing));
    const bladeHeight = clumpHeight * (0.75 + rng() * 0.25);
    const lean = rng() * THREE.MathUtils.degToRad(25);
    const baseWidth = 0.012 + rng() * 0.006;
    const rootRadius = clumpHeight * 0.035 * Math.sqrt(rng());
    const rootBearing = rng() * Math.PI * 2;
    const centres: THREE.Vector3[] = [new THREE.Vector3(
      Math.cos(rootBearing) * rootRadius,
      0,
      Math.sin(rootBearing) * rootRadius,
    )];
    let sideways = 0;

    for (let row = 1; row < rows; row++) {
      const t = row / (rows - 1);
      const dy = bladeHeight / (rows - 1);
      // The intended lean grows along the blade. A small seeded turn at every
      // interval keeps the spine curved rather than making it one straight ray.
      const forwardAngle = Math.max(
        0,
        Math.min(THREE.MathUtils.degToRad(25), lean * t + (rng() - 0.5) * 0.04),
      );
      sideways = Math.max(-0.08, Math.min(0.08, sideways + (rng() - 0.5) * 0.045));
      let forwardSlope = Math.tan(forwardAngle);
      let sideSlope = Math.tan(sideways);
      const slope = Math.hypot(forwardSlope, sideSlope);
      const maxSlope = Math.tan(THREE.MathUtils.degToRad(25));
      if (slope > maxSlope) {
        forwardSlope *= maxSlope / slope;
        sideSlope *= maxSlope / slope;
      }
      centres.push(
        centres[row - 1]
          .clone()
          .addScaledVector(outward, dy * forwardSlope)
          .addScaledVector(widthDirection, dy * sideSlope)
          .setY(bladeHeight * t),
      );
    }

    const positions = new Float32Array(rows * 2 * 3);
    const normals = new Float32Array(rows * 2 * 3);
    const uvs = new Float32Array(rows * 2 * 2);
    for (let row = 0; row < rows; row++) {
      const t = row / (rows - 1);
      const halfWidth = baseWidth * 0.5 * (1 - t);
      const tangent = row === 0
        ? centres[1].clone().sub(centres[0])
        : row === rows - 1
          ? centres[row].clone().sub(centres[row - 1])
          : centres[row + 1].clone().sub(centres[row - 1]);
      const normal = tangent.cross(widthDirection).normalize();
      const left = centres[row].clone().addScaledVector(widthDirection, -halfWidth);
      const right = centres[row].clone().addScaledVector(widthDirection, halfWidth);
      const vertex = row * 2;
      positions.set([left.x, left.y, left.z, right.x, right.y, right.z], vertex * 3);
      normals.set([normal.x, normal.y, normal.z, normal.x, normal.y, normal.z], vertex * 3);
      uvs.set([0, t, 1, t], vertex * 2);
    }

    const indices: number[] = [];
    for (let row = 0; row < rows - 1; row++) {
      const left = row * 2;
      const right = left + 1;
      const nextLeft = left + 2;
      const nextRight = left + 3;
      indices.push(left, nextLeft, right);
      if (row < rows - 2) indices.push(right, nextLeft, nextRight);
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
    geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    parts.push(geometry);
  }

  const merged = mergeGeometries(parts);
  parts.forEach((part) => part.dispose());

  const colors = new Float32Array(merged.attributes.position.count * 3);
  const bladeU = new Float32Array(merged.attributes.position.count);
  const root = [0.15, 0.12, 0.08] as const;
  for (let vertex = 0; vertex < merged.attributes.position.count; vertex++) {
    const row = Math.floor((vertex % (rows * 2)) / 2);
    const t = row / (rows - 1);
    colors[vertex * 3] = root[0] + (1 - root[0]) * t;
    colors[vertex * 3 + 1] = root[1] + (1 - root[1]) * t;
    colors[vertex * 3 + 2] = root[2] + (1 - root[2]) * t;
    // The vertex values are the two blade edges. Rasterization interpolates
    // them into the continuous 0..1 fragment coordinate the texture needs.
    bladeU[vertex] = vertex % 2;
  }
  merged.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  merged.setAttribute("aBladeU", new THREE.BufferAttribute(bladeU, 1));
  bakeFlex(merged, (y) => y / clumpHeight);
  return merged;
}

/**
 * Bake the `aFlex` attribute windFoliagePositionNode reads: per vertex,
 * flex(y) clamped to [0, 1]. 0 = rooted (never moves), 1 = free tip.
 */
export function bakeFlex(
  geometry: THREE.BufferGeometry,
  flexOfY: (y: number) => number,
): THREE.BufferGeometry {
  const pos = geometry.attributes.position;
  const flex = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    flex[i] = Math.min(1, Math.max(0, flexOfY(pos.getY(i))));
  }
  geometry.setAttribute("aFlex", new THREE.BufferAttribute(flex, 1));
  return geometry;
}

/** Minimal position/normal/uv/aFlex merge — avoids a BufferGeometryUtils
 * import. `materialIndices` (parallel to `parts`) emits geometry groups so a
 * merged geometry can carry a material array (trunk + canopy).
 *
 * ADJACENT PARTS SHARING A MATERIAL COALESCE INTO ONE GROUP. A group is a draw
 * call, and this merge is used to build ONE geometry that an InstancedMesh then
 * draws for a whole forest — so a group per part multiplies across every plant
 * on screen. `branchingPlant` emits 40+ bark parts followed by its leaf cards;
 * without coalescing that is 67 draw calls per plant instead of 2. `simpleTree`
 * and `crossQuads` are unaffected: their parts already alternate or carry no
 * indices at all, so no existing geometry's groups move. */
function mergeGeometries(
  parts: THREE.BufferGeometry[],
  materialIndices?: number[],
): THREE.BufferGeometry {
  let vertexCount = 0;
  let indexCount = 0;
  for (const g of parts) {
    vertexCount += g.attributes.position.count;
    indexCount += g.index ? g.index.count : 0;
  }

  const position = new Float32Array(vertexCount * 3);
  const normal = new Float32Array(vertexCount * 3);
  const uv = new Float32Array(vertexCount * 2);
  const hasFlex = parts.every((g) => g.attributes.aFlex);
  const flex = hasFlex ? new Float32Array(vertexCount) : null;
  // A tangent on ANY part means a tangent on every vertex: an attribute is
  // whole-geometry, and a part without one (a leaf card) gets a unit vector
  // perpendicular to its normal so a tangent-reading shader stays finite.
  const hasTangent = parts.some((g) => g.attributes.tangent);
  const tangent = hasTangent ? new Float32Array(vertexCount * 4) : null;
  const index = new Uint16Array(indexCount);

  const out = new THREE.BufferGeometry();
  const groups: { start: number; count: number; material: number }[] = [];
  let vo = 0;
  let io = 0;
  for (let part = 0; part < parts.length; part++) {
    const g = parts[part];
    const p = g.attributes.position.array as ArrayLike<number>;
    const n = g.attributes.normal.array as ArrayLike<number>;
    const t = g.attributes.uv.array as ArrayLike<number>;
    const count = g.attributes.position.count;
    position.set(p, vo * 3);
    normal.set(n, vo * 3);
    uv.set(t, vo * 2);
    if (flex) flex.set(g.attributes.aFlex.array as ArrayLike<number>, vo);
    if (tangent) {
      if (g.attributes.tangent) {
        tangent.set(g.attributes.tangent.array as ArrayLike<number>, vo * 4);
      } else {
        for (let k = 0; k < count; k++) {
          const nx = n[k * 3];
          const ny = n[k * 3 + 1];
          const nz = n[k * 3 + 2];
          // Reference axis off the normal, projected onto its plane.
          const ry = Math.abs(ny) < 0.9 ? 1 : 0;
          const rx = 1 - ry;
          const dot = rx * nx + ry * ny;
          let tx = rx - nx * dot;
          let ty = ry - ny * dot;
          let tz = -nz * dot;
          const inv = 1 / Math.sqrt(tx * tx + ty * ty + tz * tz);
          tx *= inv;
          ty *= inv;
          tz *= inv;
          const o = (vo + k) * 4;
          tangent[o] = tx;
          tangent[o + 1] = ty;
          tangent[o + 2] = tz;
          tangent[o + 3] = 1;
        }
      }
    }
    const gi = g.index!;
    for (let k = 0; k < gi.count; k++) index[io + k] = gi.getX(k) + vo;
    if (materialIndices) {
      const material = materialIndices[part];
      const open = groups[groups.length - 1];
      // Extend the run rather than opening a second group for the same
      // material — see the note above; this is a draw call per plant.
      if (open && open.material === material) open.count += gi.count;
      else groups.push({ start: io, count: gi.count, material });
    }
    vo += count;
    io += gi.count;
  }
  for (const group of groups) out.addGroup(group.start, group.count, group.material);

  out.setAttribute("position", new THREE.BufferAttribute(position, 3));
  out.setAttribute("normal", new THREE.BufferAttribute(normal, 3));
  out.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  if (flex) out.setAttribute("aFlex", new THREE.BufferAttribute(flex, 1));
  if (tangent) out.setAttribute("tangent", new THREE.BufferAttribute(tangent, 4));
  out.setIndex(new THREE.BufferAttribute(index, 1));
  out.computeBoundingSphere();
  return out;
}

export interface SimpleTreeOptions {
  /** Total height in meters, trunk base to canopy tip. */
  height?: number;
  trunkRadius?: number;
  /** Canopy card width — the tree's visual breadth. */
  canopyWidth?: number;
}

/**
 * A zero-asset tree: a low-poly tapered trunk plus a crossQuads canopy, merged
 * with geometry groups so one InstancedMesh draws both — pass
 * `[barkMaterial, canopyMaterial]` as the species material array (group 0 is
 * the trunk, group 1 the canopy).
 *
 * ONE CONTINUOUS FLEX CURVE across both parts, keyed to absolute height:
 * flex(y) = (y/height)². Two curves (a stiff trunk law and a separate canopy
 * law) look reasonable and are wrong — they disagree at the junction, so a
 * strong gust slides the canopy off the trunk top. A single curve is also the
 * honest physics: a tree bends progressively, roots rigid, crown free. The
 * two materials must then share one windResponse for the same reason.
 */
export function simpleTree({
  height = 6,
  trunkRadius = 0.22,
  canopyWidth = 3.6,
}: SimpleTreeOptions = {}): THREE.BufferGeometry {
  const flexOfY = (y: number) => (y / height) ** 2;

  const trunkHeight = height * 0.45;
  const trunk = new THREE.CylinderGeometry(trunkRadius * 0.55, trunkRadius, trunkHeight, 5, 1);
  trunk.translate(0, trunkHeight / 2, 0);
  bakeFlex(trunk, flexOfY);
  // Bark v in METRES from the ground, the same convention branchingPlant bakes,
  // so barkMaterial tiles at one physical scale on both. CylinderGeometry bakes
  // v as 0..1 over its height; u (the angle fraction) is kept.
  const trunkUv = trunk.attributes.uv;
  const trunkPos = trunk.attributes.position;
  for (let i = 0; i < trunkUv.count; i++) trunkUv.setY(i, trunkPos.getY(i));

  const canopyBase = height * 0.3;
  const canopy = crossQuads(canopyWidth, height - canopyBase, 3);
  canopy.translate(0, canopyBase, 0);
  // crossQuads baked flex against its OWN local height; rebake against the
  // tree's absolute height now that it sits at canopyBase.
  bakeFlex(canopy, flexOfY);

  const merged = mergeGeometries([trunk, canopy], [0, 1]);
  trunk.dispose();
  canopy.dispose();
  return merged;
}

export interface BranchingPlantOptions {
  /** WHICH plant. Same seed and same options give the same mesh, forever; two
   *  seeds give two different plants of the same species. This is the parameter
   *  `simpleTree` does not have, and its absence is why a forest built from it
   *  is one silhouette repeated at different scales and yaws. */
  seed?: number;
  /** SKELETON height in metres, root to the highest branch tip.
   *
   *  THE MESH IS NOT EXACTLY THIS TALL, in either direction, and the earlier
   *  wording here ("a little taller whenever it has leaves") was simply wrong.
   *  Branch lean means the skeleton reaches about 94% of `height`, while leaf
   *  cards centre on their tips and push back up past it by half a card. Which
   *  effect wins depends on `leafSize / height`. Measured at the defaults:
   *  height 2 gives 2.39, height 6 gives 6.27, height 11 gives 11.11, height 30
   *  gives 29.53. The fixture holds the whole range to within ±10/25%. */
  height?: number;
  /** How many times a branch splits. 0 is a bare pole. */
  levels?: number;
  /** Children per split. */
  splits?: number;
  /** How far a child leans off its parent, in degrees. */
  spread?: number;
  /** How much shorter each generation is: 0.4 is a squat shrub, 0.85 a tall
   *  open tree. CLAMPED TO 0.05..0.95, and the clamp is worth knowing about
   *  because the value you typed may not be the value you get. Below 0.05 a
   *  generation is a nub; at or above 1 the plant grows outward forever and the
   *  geometric series that normalizes total height stops converging — at -1 it
   *  is exactly zero, which once turned a 6 metre plant into a 7.4 million
   *  metre one. */
  falloff?: number;
  /** Trunk radius at the root, in metres. */
  trunkRadius?: number;
  /** Blade LENGTH of one leaf, in metres — real leaves are grown as placed
   *  geometry along the terminal twigs (phyllotaxis), not billboard cards, so
   *  this is a leaf (~0.05–0.2 m), not a canopy card. 0 grows a bare winter
   *  skeleton and emits no second material group at all. */
  leafSize?: number;
  /** Internode spacing along a terminal twig, in metres — the distance between
   *  successive leaves on a shoot. Smaller is denser foliage. Default 0.035. The
   *  total leaf count is still capped by the index-buffer budget. */
  leafSpacing?: number;
  /** How hard the seed bends each branch off its ideal direction, 0..1. At 0
   *  every plant of a given (levels, splits) is the same regular fan, whatever
   *  the seed — which is the vacuous case, and the gate asserts against it. */
  crook?: number;
  /** How much each branch CURVES along its own length, 0..1. Every segment is
   *  a planar arc with a seeded bend direction and magnitude; twigs bend up to
   *  about 35° at 1, the trunk a third of that. 0 is straight rods. The
   *  curvature draws come from their own rng stream, so changing this never
   *  reshuffles a plant's fork structure. */
  curvature?: number;
}

// ALLOMETRY — one growth driver shapes the whole plant by power laws, so a big
// tree is a STOUTER, MORE-BRANCHED specimen and not a scaled copy of a small
// one. The exponents are the coupling: girth grows faster than height (>1), so
// a tall tree is thick at the base; leaves grow slower than the tree (<1); and
// each decade of size adds branch orders, which is what raises leaf DENSITY
// (more tips carry more cards). Everything is identity-centred at size=1 — every
// factor is ×1 and +0 — so the reference specimen is `base` passed straight
// through. Same principle as dryad's deriveTraits, one physical law not an
// archetype.
const GIRTH_EXP = 1.3; // trunk girth ∝ size^1.3 — stout, not spindly
const LEAF_AREA_EXP = 0.5; // leaf blade length ∝ size^0.5 — leaves lag the trunk
const BRANCH_ORDER_GAIN = 2; // extra branch orders per decade (log10) of size

/**
 * Map one `size` driver to a coherent set of {@link BranchingPlantOptions}: a
 * bigger size is taller, disproportionately thicker, more deeply branched, and
 * larger-leaved — not the same tree scaled. Feed the result to
 * {@link branchingPlant}. `size` 1 returns `base` unchanged (identity).
 */
export function allometricPlant(size: number, base: BranchingPlantOptions = {}): BranchingPlantOptions {
  const s = Number.isFinite(size) && size > 0 ? size : 1;
  return {
    ...base,
    height: (base.height ?? 6) * s,
    trunkRadius: (base.trunkRadius ?? 0.18) * Math.pow(s, GIRTH_EXP),
    levels: (base.levels ?? 3) + Math.round(Math.log10(s) * BRANCH_ORDER_GAIN),
    leafSize: (base.leafSize ?? 0.16) * Math.pow(s, LEAF_AREA_EXP),
  };
}

/**
 * THE WORK BUDGET, and it is a refusal rather than a clamp on the inputs.
 *
 * At the declared maxima (levels 5, splits 5) the ideal skeleton is 3,906
 * segments — about 72,000 vertices for ONE plant, which is a hang wearing the
 * costume of a parameter. Growth stops at this many segments instead.
 *
 * IT MUST BE BREADTH-FIRST, and that is the whole reason growth is a queue
 * rather than a recursion. Depth-first spends the entire budget down the first
 * child: measured at (5,5), all 511 non-root segments went to ONE top-level
 * branch and the other four were absent — a one-armed tree, not a smaller tree.
 * Level by level, the budget instead drops the deepest and most numerous twigs,
 * which is the same principle the LOD tiers above already commit to ("dropping
 * detail only ever removes plants", never reshuffles them).
 *
 * Deterministic either way: the queue order is fixed, so a plant that hits the
 * budget is the same plant every time.
 */
const MAX_PLANT_SEGMENTS = 512;

/** How many sides a TWIG has; the trunk and first orders get more (see
 *  `branchSides`). Five reads as round three metres away and costs 19 vertices
 *  a segment (three rings and a cap); a forest is instanced, so this number is
 *  multiplied by every plant on screen.
 *
 *  COUPLED TO THE INDEX BUFFER, which nothing else says. `mergeGeometries`
 *  writes a `Uint16Array`, so vertex indices above 65,535 WRAP SILENTLY — no
 *  throw, just a corrupted mesh. Today's worst case is 512 segments × 19 (the
 *  few thicker low-order segments add ~300) + 511 leaf cards × 8, about 14,000
 *  vertices, so there is 4.6x headroom, and the worst case is pinned by a test.
 *  Raising this constant or MAX_PLANT_SEGMENTS far enough spends it. Keep their
 *  product under ~5,000 vertices of margin, or widen the index buffer first. */
const BRANCH_SIDES = 5;

interface Segment {
  from: THREE.Vector3;
  /** Growth direction at the base. */
  dir: THREE.Vector3;
  /** Arc length of the segment. */
  length: number;
  /** Base (thick) radius of this branch; the tip is `radius * taper`. */
  radius: number;
  depth: number;
  /** Index of this segment in the returned array (root = 0). */
  index: number;
  /** Index of the parent branch this one forks off, or -1 for the root. */
  parentIndex: number;
  /** The segment is a planar arc turning by `turn` radians about `turnAxis`
   *  (unit, perpendicular to `dir`). 0 is a straight rod. */
  turn: number;
  turnAxis: THREE.Vector3;
  /** Where the arc ends and which way it points there — the base and reference
   *  direction of the children. */
  end: THREE.Vector3;
  endDir: THREE.Vector3;
}

/** Most a twig turns over its length at `curvature` 1, radians. */
const MAX_TURN = 0.6;
/** The trunk's share of that: a trunk is a column, a twig is a whip. */
const TRUNK_TURN = 0.35;

/** Two unit vectors perpendicular to `dir` and to each other. The reference is
 *  only a reference; when `dir` is already vertical, X supplies a substitute. */
function perpendicularPair(dir: THREE.Vector3): [THREE.Vector3, THREE.Vector3] {
  const reference = Math.abs(dir.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const side = new THREE.Vector3().crossVectors(dir, reference).normalize();
  const other = new THREE.Vector3().crossVectors(dir, side).normalize();
  return [side, other];
}

/** The point and tangent `s` metres along a segment's arc. Closed form for a
 *  planar arc of radius length/turn; the straight segment is its limit. */
function alongArc(segment: Segment, s: number, point: THREE.Vector3, tangent: THREE.Vector3): void {
  const { from, dir, length, turn, turnAxis } = segment;
  if (turn < 1e-6) {
    point.copy(from).addScaledVector(dir, s);
    tangent.copy(dir);
    return;
  }
  const theta = (turn * s) / length;
  const radius = length / turn;
  // The bend direction: turning `dir` about the axis swings it toward this.
  const bx = turnAxis.y * dir.z - turnAxis.z * dir.y;
  const by = turnAxis.z * dir.x - turnAxis.x * dir.z;
  const bz = turnAxis.x * dir.y - turnAxis.y * dir.x;
  const sin = Math.sin(theta);
  const cos = Math.cos(theta);
  point.set(
    from.x + dir.x * radius * sin + bx * radius * (1 - cos),
    from.y + dir.y * radius * sin + by * radius * (1 - cos),
    from.z + dir.z * radius * sin + bz * radius * (1 - cos),
  );
  tangent.set(dir.x * cos + bx * sin, dir.y * cos + by * sin, dir.z * cos + bz * sin).normalize();
}

/** The grown skeleton, before it becomes geometry. Pure and testable. */
export interface PlantSkeleton {
  segments: Segment[];
  tips: Segment[];
  /** Per-branch radius taper (tip = base × taper); also the fork's area budget. */
  taper: number;
  totalHeight: number;
  leafCard: number;
}

/**
 * A PROCEDURAL PLANT — a branching skeleton grown from parameters, not a card
 * cluster.
 *
 * ADDITIVE BESIDE `simpleTree`, deliberately, and not a replacement for it.
 * `simpleTree`'s exact geometry is pinned by the flora gate
 * (`vegetation-biome.test.ts` holds its bounding box to three decimals), so
 * swapping it out here would silently move the three declared palettes. When a
 * palette adopts this generator that will be a deliberate look change, and those
 * pins are precisely the thing that will make it visible in a diff.
 *
 * What it adds that `simpleTree` cannot express: STRUCTURE that varies. A tree
 * built from a fixed trunk plus a fixed canopy card has three parameters and one
 * silhouette; every specimen in a forest is that silhouette scaled and turned.
 * Here the skeleton itself is grown — how many times it splits, how wide, how
 * fast it tapers, and how far the seed bends each branch off its ideal — so two
 * seeds are two different plants rather than two sizes of one.
 *
 * ONE CONTINUOUS FLEX CURVE, keyed to absolute height, exactly as `simpleTree`
 * argues: flex(y) = (y/height)². Per-branch flex laws look reasonable and are
 * wrong — they disagree where branches meet, so a gust slides a limb off its
 * parent. Roots rigid, crown free, one law for the whole plant.
 *
 * Groups match `simpleTree`'s contract so this drops into the same species
 * material array: group 0 is bark, group 1 is leaves. With `leafSize: 0` there
 * are no leaves and no second group, so a caller must pass a single material.
 *
 * Render-layer geometry: no simulation reads it, so it carries no cross-engine
 * determinism burden. It is still deterministic per (seed, options) — a forest
 * that reshuffled itself on every remount would be unusable.
 */
/**
 * Grow the branching skeleton — pure math, no geometry, so the fork model is
 * unit-testable. Radii follow the PIPE MODEL (Shinozaki/da Vinci): at every
 * fork the parent's cross-section is shared among its children, so
 * Σ r_child² = r_parent_tip². With `splits` equal children that is
 * r_child = (r_parent × taper) / √splits — the branches thin as they divide
 * instead of each inheriting the parent's full width.
 */
export function plantSegments({
  seed = 0,
  height = 6,
  levels = 3,
  splits = 3,
  spread = 38,
  falloff = 0.7,
  trunkRadius = 0.18,
  leafSize = 0.16,
  crook = 0.35,
  curvature = 0.5,
}: BranchingPlantOptions = {}): PlantSkeleton {
  // EVERY PARAMETER THROUGH ONE DOOR, and NaN is why. `Math.round(NaN)` is NaN,
  // `Math.min(5, NaN)` is NaN, and `depth >= NaN` is false forever — so a single
  // non-finite input used to grow to the budget and emit 18,432 NaN position
  // floats, which three then turns into a NaN bounding sphere and undefined
  // frustum culling. NaN does not throw; it walks through every comparison and
  // comes out the far side looking like geometry.
  //
  // `falloff` gets a clamp for a different reason, measured rather than feared:
  // it was the one structural parameter without one, and the geometric series
  // divides by (1 - falloff). At -1 the series is exactly 0, the guard floor of
  // 1e-6 takes over, and a plant declared 6 metres comes out 7.4 million metres
  // tall — an InstancedMesh whose bounding sphere never leaves the frustum,
  // which is precisely the cost this file's CENTRAL DECISION exists to avoid.
  const number = (value: number, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) ? value : fallback;
  const clamp = (value: number, low: number, high: number) =>
    value < low ? low : value > high ? high : value;

  const rng = mulberry32(mix32(number(seed, 0), 0x5bf03635));
  // ITS OWN STREAM, drawn once per segment in index order: the fork draws above
  // stay exactly where they were, so turning curvature up or down bends the
  // plant you have rather than growing a different one.
  const curve = mulberry32(mix32(number(seed, 0), 0x0c3a7e5d));
  const bendAmount = clamp(number(curvature, 0.5), 0, 1);
  const bend = (segment: Segment): void => {
    const bearing = curve() * Math.PI * 2;
    const share = 0.4 + 0.6 * curve();
    const [side, other] = perpendicularPair(segment.dir);
    segment.turnAxis
      .copy(side)
      .multiplyScalar(Math.cos(bearing))
      .addScaledVector(other, Math.sin(bearing))
      .normalize();
    segment.turn = bendAmount * MAX_TURN * (segment.depth === 0 ? TRUNK_TURN : 1) * share;
    alongArc(segment, segment.length, segment.end, segment.endDir);
  };
  const levelCount = clamp(Math.round(number(levels, 3)), 0, 5);
  const splitCount = clamp(Math.round(number(splits, 3)), 1, 5);
  const crookAmount = clamp(number(crook, 0.35), 0, 1);
  // Below 0.05 a generation is a nub; at or above 1 a plant grows outward
  // forever and the series stops converging.
  const taper = clamp(number(falloff, 0.7), 0.05, 0.95);
  const spreadDegrees = clamp(number(spread, 38), 0, 179);
  const rootRadius = Math.max(1e-4, number(trunkRadius, 0.18));
  const leafCard = Math.max(0, number(leafSize, 0.9));
  const totalHeight = Math.max(1e-3, number(height, 6));
  // The trunk's share of the total height, so that a plant with more levels
  // still finishes at `height` rather than growing past it: the geometric
  // series 1 + f + f² + … must sum to the whole.
  // `taper` is clamped strictly below 1, so the closed form never divides by
  // zero and the `falloff === 1` special case the first draft carried is gone
  // along with the value that needed it.
  const series = (1 - Math.pow(taper, levelCount + 1)) / (1 - taper);
  const rootLength = totalHeight / series;

  const segments: Segment[] = [];
  const tips: Segment[] = [];

  // LEVEL BY LEVEL. The queue holds the current generation; each pass grows the
  // next one whole, or not at all. See MAX_PLANT_SEGMENTS: depth-first spends
  // the budget down one limb and returns a one-armed tree.
  const root: Segment = {
    from: new THREE.Vector3(0, 0, 0),
    dir: new THREE.Vector3(0, 1, 0),
    length: rootLength,
    radius: rootRadius,
    depth: 0,
    index: 0,
    parentIndex: -1,
    turn: 0,
    turnAxis: new THREE.Vector3(1, 0, 0),
    end: new THREE.Vector3(),
    endDir: new THREE.Vector3(),
  };
  bend(root);
  let frontier: Segment[] = [root];
  segments.push(root);

  for (let depth = 0; depth < levelCount && frontier.length > 0; depth++) {
    const next: Segment[] = [];
    // A generation is all-or-nothing: growing half of one would put the budget
    // back in the business of deciding which limbs a plant keeps.
    if (segments.length + frontier.length * splitCount > MAX_PLANT_SEGMENTS) break;
    for (const parent of frontier) {
      // Children grow from where the parent's ARC ends, fanned around the
      // direction it points there — an orthonormal frame around that direction
      // lets a child lean off it in any bearing.
      const [side, other] = perpendicularPair(parent.endDir);
      for (let i = 0; i < splitCount; i++) {
        // Children fan evenly around the parent, then the seed bends each one
        // off that ideal. `crook` 0 leaves the fan perfectly regular.
        const bearing = (i / splitCount) * Math.PI * 2 + (rng() - 0.5) * crookAmount * Math.PI;
        const lean = ((spreadDegrees * Math.PI) / 180) * (1 + (rng() - 0.5) * crookAmount);
        const childDir = parent.endDir
          .clone()
          .multiplyScalar(Math.cos(lean))
          .addScaledVector(side, Math.sin(lean) * Math.cos(bearing))
          .addScaledVector(other, Math.sin(lean) * Math.sin(bearing))
          .normalize();
        const jitter = 1 + (rng() - 0.5) * crookAmount * 0.6;
        const child: Segment = {
          from: parent.end.clone(),
          dir: childDir,
          length: parent.length * taper * jitter,
          // Pipe model: the parent's tip cross-section (radius·taper)² is split
          // across its `splitCount` equal children, so Σ r_child² = r_tip².
          radius: (parent.radius * taper) / Math.sqrt(splitCount),
          depth: depth + 1,
          index: segments.length,
          parentIndex: parent.index,
          turn: 0,
          turnAxis: new THREE.Vector3(1, 0, 0),
          end: new THREE.Vector3(),
          endDir: new THREE.Vector3(),
        };
        bend(child);
        segments.push(child);
        next.push(child);
      }
    }
    frontier = next;
  }
  // Whatever generation growth stopped on carries the leaves.
  tips.push(...frontier);

  return { segments, tips, taper, totalHeight, leafCard };
}

/** The frame a branch tube is built in. See `plantFrames`. */
export interface BranchFrame {
  /** Unit vector perpendicular to the segment; the tube's U seam (u = 0) sits here. */
  normal: THREE.Vector3;
  /** `dir × normal`, completing the right-handed frame. */
  binormal: THREE.Vector3;
  /** Arc length from the root to this segment's base, metres. */
  arcStart: number;
  /** The same frame carried along the arc to its end (perpendicular to
   *  `endDir`); the children transport from this one. */
  endNormal: THREE.Vector3;
  endBinormal: THREE.Vector3;
}

/**
 * A ROTATION-MINIMIZING FRAME along every limb, by parallel transport.
 *
 * A tube needs a bearing for its U seam. Taking it from the segment direction
 * alone (the minimal rotation from world Y, which is what aiming a
 * CylinderGeometry does) makes the seam swing to a new bearing at every fork,
 * so any texture twists there. Transporting the PARENT's frame instead — rotate
 * it by the minimal rotation from the parent direction to the child direction —
 * keeps the component of the normal along the rotation axis unchanged, which is
 * what "no twist" means for a polyline. The root takes world X.
 *
 * `arcStart` accumulates the same way, so V can be metres from the root.
 * Segments are indexed breadth-first with every parent before its children, so
 * one pass suffices.
 */
export function plantFrames(skeleton: PlantSkeleton): BranchFrame[] {
  const { segments } = skeleton;
  const frames: BranchFrame[] = new Array(segments.length);
  const rotation = new THREE.Quaternion();
  for (const segment of segments) {
    const normal = new THREE.Vector3();
    let arcStart = 0;
    if (segment.parentIndex < 0) {
      normal.set(Math.abs(segment.dir.x) > 0.9 ? 0 : 1, 0, Math.abs(segment.dir.x) > 0.9 ? 1 : 0);
    } else {
      const parent = segments[segment.parentIndex];
      const parentFrame = frames[segment.parentIndex];
      rotation.setFromUnitVectors(parent.endDir, segment.dir);
      normal.copy(parentFrame.endNormal).applyQuaternion(rotation);
      arcStart = parentFrame.arcStart + parent.length;
    }
    // Re-project: a quaternion rotation of a unit vector drifts by an ulp or
    // two per step, and a frame five levels deep should still be exact enough
    // for the tangent test below to hold at 1e-6.
    normal.addScaledVector(segment.dir, -normal.dot(segment.dir)).normalize();
    const binormal = new THREE.Vector3().crossVectors(segment.dir, normal);
    // Along the arc, parallel transport IS rotation about the bend axis: a
    // planar curve's rotation-minimizing frame turns with the tangent and
    // never about it.
    const endNormal = normal.clone().applyAxisAngle(segment.turnAxis, segment.turn);
    endNormal.addScaledVector(segment.endDir, -endNormal.dot(segment.endDir)).normalize();
    const endBinormal = new THREE.Vector3().crossVectors(segment.endDir, endNormal);
    frames[segment.index] = { normal, binormal, arcStart, endNormal, endBinormal };
  }
  return frames;
}

/**
 * Tube resolution by branch depth. The trunk is one segment and its silhouette
 * is the whole tree's; twigs are dozens and three metres away. Eight sides on
 * the trunk costs less than one extra twig level of five.
 */
const BRANCH_SIDES_BY_DEPTH = [8, 7, 6, BRANCH_SIDES];
/** A child's buried base ring, as a fraction of the parent's tip radius. Under
 *  1 so the ring stays inside the parent's wood at any lean. */
const BURIED_RADIUS = 0.8;
/** How far past the tip the cap centre rises, in tip radii. */
const CAP_DOME = 0.6;
/** Rings along a segment's arc by depth: a curved trunk needs the samples, a
 *  twig is a short chord anyway. Includes the base and tip rings. */
const BRANCH_RINGS_BY_DEPTH = [5, 4, 3, 3];
export function branchRings(depth: number): number {
  return BRANCH_RINGS_BY_DEPTH[Math.min(Math.max(0, depth | 0), BRANCH_RINGS_BY_DEPTH.length - 1)];
}
export function branchSides(depth: number): number {
  return BRANCH_SIDES_BY_DEPTH[Math.min(Math.max(0, depth | 0), BRANCH_SIDES_BY_DEPTH.length - 1)];
}

/**
 * One tapered tube for a segment, built directly in its frame, shaped so a
 * branch GROWS OUT of its parent instead of being glued to its tip.
 *
 * Three rings and a cap. For a child: the base ring is SUNK into the parent by
 * the parent's tip radius, at the parent's tip radius, so it sits inside the
 * parent's wood; the COLLAR ring a little way out is where the branch reaches
 * its own radius, so the surface flares out of the parent the way a real branch
 * collar does; the tip ring is the taper's end. The root has no parent, so its
 * middle ring is a plain taper midpoint. The CAP closes the tip with a centre
 * vertex, so looking down a fork never shows the inside of the tube.
 *
 * u = angle fraction (the seam vertex is doubled so U can wrap), v = arc length
 * from the root in metres along the segment's axis, normals carry the taper
 * slope of the bands they border (averaged at the shared ring), and a vec4
 * tangent along +U rides every vertex (w = +1: N × T points along the branch).
 * 3 × (sides + 1) + 1 vertices per segment — 28 on the trunk, 19 on a twig —
 * against a 16-bit index and a 512-segment budget: under a quarter of the
 * ceiling with the leaf cards on top.
 */
function branchTube(
  segment: Segment,
  frame: BranchFrame,
  taper: number,
  parent: Segment | null,
): THREE.BufferGeometry {
  const sides = branchSides(segment.depth);
  const ring = sides + 1;
  const ringCount = branchRings(segment.depth);
  const count = ring * ringCount + 1;
  const position = new Float32Array(count * 3);
  const normal = new Float32Array(count * 3);
  const uv = new Float32Array(count * 2);
  const tangent = new Float32Array(count * 4);
  const index = new Uint16Array((ringCount - 1) * sides * 6 + sides * 3);

  const own = segment.radius;
  const tip = segment.radius * taper;
  // The segment's own taper law, by arc length along it.
  const radiusAt = (s: number) => own + (tip - own) * (s / segment.length);

  // A ring: its centre, the arc's tangent there, its frame (transported along
  // the arc by rotation about the bend axis), its radius and its v.
  interface Ring {
    c: THREE.Vector3;
    d: THREE.Vector3;
    n: THREE.Vector3;
    b: THREE.Vector3;
    radius: number;
    v: number;
  }
  const ringAt = (s: number): Ring => {
    const c = new THREE.Vector3();
    const d = new THREE.Vector3();
    alongArc(segment, s, c, d);
    const theta = segment.turn < 1e-6 ? 0 : (segment.turn * s) / segment.length;
    const n = frame.normal.clone().applyAxisAngle(segment.turnAxis, theta);
    n.addScaledVector(d, -n.dot(d)).normalize();
    const b = new THREE.Vector3().crossVectors(d, n);
    return { c, d, n, b, radius: radiusAt(s), v: frame.arcStart + s };
  };

  // The base ring of a child sits ON THE PARENT'S AXIS, one tip-radius below
  // the parent's end, at BURIED_RADIUS of the tip radius: every point of it is
  // then inside the parent's wood whatever the lean, so nothing pokes out of
  // the parent's flank. (Sinking it along the child's own axis instead put the
  // ring's far side through the parent's side wall as a flat ledge at every
  // fork.) The collar ring is where the branch reaches its own radius; the
  // rest are spaced evenly along the arc to the tip.
  const rings: Ring[] = [];
  if (parent) {
    const parentTip = parent.radius * taper;
    const sink = parentTip;
    const collar = Math.min(2 * parentTip, 0.5 * segment.length);
    rings.push({
      c: parent.end.clone().addScaledVector(parent.endDir, -sink),
      d: segment.dir,
      n: frame.normal,
      b: frame.binormal,
      radius: parentTip * BURIED_RADIUS,
      v: frame.arcStart - sink,
    });
    const rest = ringCount - 1;
    for (let k = 0; k < rest; k++) {
      rings.push(ringAt(collar + ((segment.length - collar) * k) / (rest - 1)));
    }
  } else {
    for (let k = 0; k < ringCount; k++) {
      rings.push(ringAt((segment.length * k) / (ringCount - 1)));
    }
  }
  // Slope of each band, positive when narrowing, over the chord between the
  // ring centres. A ring's normal tilts by the mean slope of its two bands.
  const slopes: number[] = [];
  for (let k = 0; k < ringCount - 1; k++) {
    const run = rings[k].c.distanceTo(rings[k + 1].c);
    slopes.push((rings[k].radius - rings[k + 1].radius) / run);
  }

  for (let r = 0; r < ringCount; r++) {
    const { c: centre, d, n, b, radius, v } = rings[r];
    const slope =
      r === 0 ? slopes[0] : r === ringCount - 1 ? slopes[r - 1] : (slopes[r - 1] + slopes[r]) / 2;
    for (let i = 0; i <= sides; i++) {
      const theta = (i / sides) * Math.PI * 2;
      const cos = Math.cos(theta);
      const sin = Math.sin(theta);
      const rx = n.x * cos + b.x * sin;
      const ry = n.y * cos + b.y * sin;
      const rz = n.z * cos + b.z * sin;
      const k = r * ring + i;
      position[k * 3] = centre.x + rx * radius;
      position[k * 3 + 1] = centre.y + ry * radius;
      position[k * 3 + 2] = centre.z + rz * radius;
      let nx = rx + d.x * slope;
      let ny = ry + d.y * slope;
      let nz = rz + d.z * slope;
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx *= inv;
      ny *= inv;
      nz *= inv;
      normal[k * 3] = nx;
      normal[k * 3 + 1] = ny;
      normal[k * 3 + 2] = nz;
      tangent[k * 4] = -n.x * sin + b.x * cos;
      tangent[k * 4 + 1] = -n.y * sin + b.y * cos;
      tangent[k * 4 + 2] = -n.z * sin + b.z * cos;
      tangent[k * 4 + 3] = 1;
      uv[k * 2] = i / sides;
      uv[k * 2 + 1] = v;
    }
  }
  // The cap centre: on the arc's end tangent, DOMED past the tip by a fraction
  // of the tip radius so a fork's top reads as a knuckle rather than a sawn face.
  const cap = ring * ringCount;
  const e = segment.end;
  const ed = segment.endDir;
  const domeRise = tip * CAP_DOME;
  position[cap * 3] = e.x + ed.x * domeRise;
  position[cap * 3 + 1] = e.y + ed.y * domeRise;
  position[cap * 3 + 2] = e.z + ed.z * domeRise;
  normal[cap * 3] = ed.x;
  normal[cap * 3 + 1] = ed.y;
  normal[cap * 3 + 2] = ed.z;
  tangent[cap * 4] = frame.endNormal.x;
  tangent[cap * 4 + 1] = frame.endNormal.y;
  tangent[cap * 4 + 2] = frame.endNormal.z;
  tangent[cap * 4 + 3] = 1;
  uv[cap * 2] = 0.5;
  uv[cap * 2 + 1] = frame.arcStart + segment.length;

  // Counter-clockwise seen from outside: (a_i, a_i+1, b_i) has the geometric
  // normal T × dir = radial; the cap's (t_i, t_i+1, centre) has radial × T = dir.
  let o = 0;
  for (let band = 0; band < ringCount - 1; band++) {
    for (let i = 0; i < sides; i++) {
      const a0 = band * ring + i;
      const a1 = a0 + 1;
      const b0 = a0 + ring;
      const b1 = b0 + 1;
      index[o++] = a0;
      index[o++] = a1;
      index[o++] = b0;
      index[o++] = a1;
      index[o++] = b1;
      index[o++] = b0;
    }
  }
  const last = ring * (ringCount - 1);
  for (let i = 0; i < sides; i++) {
    index[o++] = last + i;
    index[o++] = last + i + 1;
    index[o++] = cap;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(position, 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(normal, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geometry.setAttribute("tangent", new THREE.BufferAttribute(tangent, 4));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  return geometry;
}

/**
 * A PROCEDURAL PLANT — the branching skeleton from `plantSegments` turned into
 * one merged, wind-flexed geometry. See `plantSegments` for the growth and the
 * pipe-model fork radii, `plantFrames` for the twist-free frame each tube is
 * built in, and `branchingPlant` overview above for the contract.
 *
 * Bark UVs: u is the angle fraction around the branch, v is metres from the
 * root along the limb — continuous across forks, and a texture tiles at the
 * same scale on a long trunk and a short twig. A vec4 `tangent` attribute
 * (along +u) is on every vertex, leaf cards included, for normal perturbation.
 */
export function branchingPlant(options: BranchingPlantOptions = {}): THREE.BufferGeometry {
  const skeleton = plantSegments(options);
  const { segments, tips, taper, totalHeight, leafCard } = skeleton;
  const frames = plantFrames(skeleton);

  const flexOfY = (y: number) => (y / totalHeight) ** 2;
  const parts: THREE.BufferGeometry[] = [];
  const groups: number[] = [];

  for (const segment of segments) {
    const parent = segment.parentIndex >= 0 ? segments[segment.parentIndex] : null;
    const branch = branchTube(segment, frames[segment.index], taper, parent);
    bakeFlex(branch, flexOfY);
    parts.push(branch);
    groups.push(0);
  }

  if (leafCard > 0) {
    // Leaves are REAL geometry grown along the terminal twigs by phyllotaxis,
    // not billboard cards. Cap the leaf count by what is left under the Uint16
    // index ceiling once the bark has taken its share, so a bushy plant can
    // never wrap the index (a 256-tip 4×4 tree at full density would).
    const barkVerts = parts.reduce((sum, p) => sum + p.attributes.position.count, 0);
    const budget = Math.max(0, Math.floor((LEAF_INDEX_CEILING - barkVerts) / LEAF_VERTS));
    const nodes = leafNodes(skeleton, frames, {
      seed: options.seed,
      size: leafCard,
      spacing: options.leafSpacing,
      maxLeaves: budget,
    });
    if (nodes.length > 0) {
      const leaves = buildLeaves(nodes);
      bakeFlex(leaves, flexOfY);
      parts.push(leaves);
      groups.push(1);
    }
  }

  const merged = mergeGeometries(parts, groups);
  parts.forEach((part) => part.dispose());
  return merged;
}

// ---------------------------------------------------------------------------
// Real leaves — placed geometry grown by phyllotaxis, sized by allometry,
// drooped by gravitropism. Replaces the billboard cards. See leaves plan L1/L2.
// ---------------------------------------------------------------------------

/** The golden angle, π(3−√5) ≈ 137.5°: the divergence between successive leaves
 *  on a shoot. The irrational turn is why a phyllotactic spiral never lines its
 *  leaves up into shadowing rows. */
export const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
/** Vertices per leaf: a 3-column × 2-row card folded along the midrib. */
const LEAF_VERTS = 6;
/** Triangles per leaf: one quad either side of the midrib crease. */
const LEAF_TRIS = 4;
/** Uint16 index ceiling with headroom, so bark + leaves never wrap silently. */
const LEAF_INDEX_CEILING = 65535 - 1024;
/** Blade width as a fraction of blade length (at the base). */
const LEAF_WIDTH_RATIO = 0.68;
/** Blade half-width at the tip as a fraction of the base half-width. */
const LEAF_TIP_NARROW = 0.35;
/** Midrib ridge height as a fraction of length — the fold that catches light on
 *  two planes so a leaf is never dead flat. */
const LEAF_FOLD = 0.16;
/** How much the leaf leans toward the twig tip (petiole angle), 0 = straight out. */
const LEAF_PETIOLE_LIFT = 0.5;
/** Gravitropism: how far the leaf droops toward the ground. */
const LEAF_DROOP = 0.45;
/** Bounded blade-length variation, ±this fraction, seeded. */
const LEAF_SIZE_JITTER = 0.4;
/** Canopy volume: blend each leaf normal this far toward outward-from-centre,
 *  baked at build time so the mass shades round with no instance-matrix access
 *  (see the canopybias guardrail). */
const LEAF_CANOPY_BIAS = 0.65;

/** One placed leaf: where it attaches and how it is oriented. Plant-local metres. */
export interface LeafNode {
  /** Attachment point on the twig surface. */
  position: THREE.Vector3;
  /** Unit midrib direction, base→tip (after petiole lift and gravitropism droop). */
  midrib: THREE.Vector3;
  /** Unit vector across the blade (midrib → right edge). */
  across: THREE.Vector3;
  /** Blade length in metres; the tip is `position + midrib × length`. */
  length: number;
  /** Metres from the root along the limb at the attachment, for wind flex. */
  arcV: number;
}

/**
 * Place leaves along the terminal twigs by golden-angle phyllotaxis.
 *
 * Each shoot carries its own spiral: leaf k sits at azimuth k·GOLDEN_ANGLE
 * (plus a seeded per-twig phase) around the twig, spaced `spacing` metres up its
 * arc, in the twig's rotation-minimizing frame — so the arrangement rides the
 * curve without twisting. Count is capped by `maxLeaves` (the index budget)
 * distributed evenly across tips, never an unbounded formula. Its own rng
 * stream, so leaves change nothing about the branch skeleton.
 *
 * The skeleton carries no seed or size, so both come in through `opts`.
 */
export function leafNodes(
  skeleton: PlantSkeleton,
  frames: BranchFrame[],
  opts: {
    seed?: number;
    size?: number;
    spacing?: number;
    maxLeaves?: number;
    /** Gravitropism: how far the blade droops toward the ground. Default LEAF_DROOP. */
    droop?: number;
  } = {},
): LeafNode[] {
  const { tips, taper } = skeleton;
  const size = Math.max(1e-3, opts.size ?? 0.12);
  const spacing = Math.max(5e-3, opts.spacing ?? 0.035);
  const droop = Math.max(0, opts.droop ?? LEAF_DROOP);
  const maxLeaves = Math.max(0, Math.floor(opts.maxLeaves ?? 1e9));
  const nodes: LeafNode[] = [];
  if (tips.length === 0 || maxLeaves === 0) return nodes;

  const rng = mulberry32(mix32(Math.trunc(opts.seed ?? 0) || 0, 0x1eaf5eed));
  const perTip = Math.max(1, Math.floor(maxLeaves / tips.length));
  const DOWN = new THREE.Vector3(0, -1, 0);
  const c = new THREE.Vector3();
  const d = new THREE.Vector3();

  for (const tip of tips) {
    const frame = frames[tip.index];
    const own = tip.radius;
    const tipR = tip.radius * taper;
    const phase = rng() * Math.PI * 2;
    const fit = Math.max(0, Math.floor((tip.length - spacing * 0.5) / spacing) + 1);
    const count = Math.min(perTip, fit);
    for (let k = 0; k < count; k++) {
      const s = Math.min(tip.length, spacing * (k + 0.5));
      // The frame `s` metres along the arc: transport the base normal by the
      // arc's own rotation, exactly as branchTube's ringAt does.
      alongArc(tip, s, c, d);
      const theta = tip.turn < 1e-6 ? 0 : (tip.turn * s) / tip.length;
      const n = frame.normal.clone().applyAxisAngle(tip.turnAxis, theta);
      n.addScaledVector(d, -n.dot(d)).normalize();
      const b = new THREE.Vector3().crossVectors(d, n);
      const radiusAtS = own + (tipR - own) * (s / tip.length);
      const az = k * GOLDEN_ANGLE + phase;
      const radial = n
        .clone()
        .multiplyScalar(Math.cos(az))
        .addScaledVector(b, Math.sin(az))
        .normalize();
      const position = c.clone().addScaledVector(radial, radiusAtS);
      // Petiole lifts the leaf toward the twig tip; gravitropism then droops it.
      const midrib = radial.clone().addScaledVector(d, LEAF_PETIOLE_LIFT).normalize();
      midrib.addScaledVector(DOWN, droop).normalize();
      const across = new THREE.Vector3().crossVectors(midrib, DOWN);
      if (across.lengthSq() < 1e-8) across.copy(b);
      across.normalize();
      const length = size * (1 - LEAF_SIZE_JITTER * 0.5 + LEAF_SIZE_JITTER * rng());
      nodes.push({ position, midrib, across, length, arcV: frame.arcStart + s });
    }
  }
  return nodes;
}

/**
 * One BufferGeometry for all leaves: each a 3×2 card folded along its midrib
 * into a shallow V (the crease catches light on two planes). The vertex normal
 * is the fold's face normal blended toward outward-from-canopy-centre and baked
 * in, so the whole crown shades as a rounded volume under three's own instance
 * normal transform — no per-instance matrix is ever reconstructed.
 *
 * No tangent attribute: `mergeGeometries` synthesises one, and the leaf material
 * does not read it. `aFlex` is baked by the caller against the plant's height.
 */
export function buildLeaves(nodes: LeafNode[]): THREE.BufferGeometry {
  const n = nodes.length;
  const position = new Float32Array(n * LEAF_VERTS * 3);
  const normal = new Float32Array(n * LEAF_VERTS * 3);
  const uv = new Float32Array(n * LEAF_VERTS * 2);
  const index = new Uint16Array(n * LEAF_TRIS * 3);

  const centre = new THREE.Vector3();
  for (const nd of nodes) centre.add(nd.position);
  if (n > 0) centre.multiplyScalar(1 / n);

  const faceN = new THREE.Vector3();
  const ridge = new THREE.Vector3();
  const along = new THREE.Vector3();
  const p = new THREE.Vector3();
  const outward = new THREE.Vector3();
  const UVS = [0, 0, 0.5, 0, 1, 0, 0, 1, 0.5, 1, 1, 1];

  let vo = 0;
  let io = 0;
  for (const nd of nodes) {
    const { position: base, midrib, across, length } = nd;
    const halfW = length * LEAF_WIDTH_RATIO * 0.5;
    const tipHalf = halfW * LEAF_TIP_NARROW;
    faceN.crossVectors(across, midrib).normalize();
    ridge.copy(faceN).multiplyScalar(length * LEAF_FOLD);
    along.copy(midrib).multiplyScalar(length);
    // baseL, baseM(ridge), baseR, tipL, tipM(ridge), tipR
    const verts = [
      base.clone().addScaledVector(across, -halfW),
      base.clone().add(ridge),
      base.clone().addScaledVector(across, halfW),
      base.clone().add(along).addScaledVector(across, -tipHalf),
      base.clone().add(along).add(ridge),
      base.clone().add(along).addScaledVector(across, tipHalf),
    ];
    for (let i = 0; i < LEAF_VERTS; i++) {
      const v = verts[i];
      const o3 = (vo + i) * 3;
      position[o3] = v.x;
      position[o3 + 1] = v.y;
      position[o3 + 2] = v.z;
      outward.copy(v).sub(centre);
      if (outward.lengthSq() < 1e-10) outward.copy(faceN);
      else outward.normalize();
      let nx = faceN.x + (outward.x - faceN.x) * LEAF_CANOPY_BIAS;
      let ny = faceN.y + (outward.y - faceN.y) * LEAF_CANOPY_BIAS;
      let nz = faceN.z + (outward.z - faceN.z) * LEAF_CANOPY_BIAS;
      const inv = 1 / (Math.hypot(nx, ny, nz) || 1);
      normal[o3] = nx * inv;
      normal[o3 + 1] = ny * inv;
      normal[o3 + 2] = nz * inv;
      uv[(vo + i) * 2] = UVS[i * 2];
      uv[(vo + i) * 2 + 1] = UVS[i * 2 + 1];
    }
    const bL = vo, bM = vo + 1, bR = vo + 2, tL = vo + 3, tM = vo + 4, tR = vo + 5;
    // Left half then right half; wound so the geometric normal agrees with faceN.
    index[io++] = bL; index[io++] = bM; index[io++] = tL;
    index[io++] = bM; index[io++] = tM; index[io++] = tL;
    index[io++] = bM; index[io++] = bR; index[io++] = tM;
    index[io++] = bR; index[io++] = tR; index[io++] = tM;
    vo += LEAF_VERTS;
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(position, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(normal, 3));
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  g.setIndex(new THREE.BufferAttribute(index, 1));
  return g;
}

// ---------------------------------------------------------------------------
// Gielis superformula leaf silhouettes — pure math, no browser, no GPU.
// Ported from dryad (vendor/dryad/src/leafTexture.js): superformulaPoint /
// superformulaOutline / pointInPolygon. See THIRD_PARTY_NOTICES.
// ---------------------------------------------------------------------------

interface SuperformulaParams {
  m: number;
  n1: number;
  n2: number;
  n3: number;
  a?: number;
  b?: number;
  /** Multiply the leaf's y before tip-up normalisation; >1 = elongated blade. */
  axialStretch?: number;
  /** Post-normalisation horizontal scale; <1 = narrow, >1 = broad. */
  xScale?: number;
}

/** One boundary sample of the Gielis superformula in polar form. */
function superformulaPoint(theta: number, p: SuperformulaParams): { x: number; y: number } {
  const { m, n1, n2, n3, a = 1, b = 1 } = p;
  const t = (m * theta) / 4;
  const cosT = Math.abs(Math.cos(t) / a);
  const sinT = Math.abs(Math.sin(t) / b);
  const inner = Math.pow(cosT, n2) + Math.pow(sinT, n3);
  if (inner === 0) return { x: 0, y: 0 };
  const r = Math.pow(inner, -1 / n1);
  if (!isFinite(r)) return { x: 0, y: 0 };
  return { x: r * Math.cos(theta), y: r * Math.sin(theta) };
}

/**
 * Closed leaf outline, tip-up and normalised: base at y=0, tip at y=1, x
 * centred on the midrib (x=0). `axialStretch` elongates before normalisation;
 * `xScale` sets breadth after. Returns the polygon vertices in order.
 */
function superformulaOutline(p: SuperformulaParams, steps = 160): { x: number; y: number }[] {
  const axialStretch = p.axialStretch ?? 2;
  const xScale = p.xScale ?? 1;

  const raw: { x: number; y: number }[] = [];
  for (let i = 0; i < steps; i++) {
    const theta = (2 * Math.PI * i) / steps;
    const pt = superformulaPoint(theta, p);
    raw.push({ x: pt.x, y: pt.y * axialStretch });
  }

  // Rotate the tip↔base axis onto +Y (tip up).
  let tipIdx = 0;
  let baseIdx = 0;
  for (let i = 1; i < raw.length; i++) {
    if (raw[i].y > raw[tipIdx].y) tipIdx = i;
    if (raw[i].y < raw[baseIdx].y) baseIdx = i;
  }
  const dx = raw[baseIdx].x - raw[tipIdx].x;
  const dy = raw[baseIdx].y - raw[tipIdx].y;
  const rot = Math.atan2(dx, dy);
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const rotated = raw.map((pt) => ({ x: pt.x * cos - pt.y * sin, y: pt.x * sin + pt.y * cos }));

  let minY = Infinity;
  let maxY = -Infinity;
  for (const pt of rotated) {
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }
  const len = maxY - minY;
  if (len === 0) return rotated;
  return rotated.map((pt) => ({ x: (pt.x / len) * xScale, y: (pt.y - minY) / len }));
}

/** Ray-cast point-in-polygon test. */
function pointInPolygon(px: number, py: number, poly: { x: number; y: number }[]): boolean {
  let inside = false;
  const n = poly.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Leaf-shape presets for the "leaves" cutout — the Gielis parameter bundles. */
export type LeafPreset = "broadleaf" | "needle" | "lobed";

const LEAF_PRESETS: Record<LeafPreset, SuperformulaParams> = {
  // Ovate broadleaf — a rounded blade roughly 3:2 tall, drawn to a soft tip.
  broadleaf: { m: 2, n1: 1.0, n2: 4, n3: 4, axialStretch: 2.0, xScale: 2.4 },
  // A single conifer needle — long and thin; the "needle" preset fans several
  // of these into a symmetric fascicle so one card reads as a spray.
  needle: { m: 2, n1: 1.0, n2: 4, n3: 4, axialStretch: 6, xScale: 0.9 },
  // Palmate lobed leaf — a rounded multi-lobed silhouette with soft sinuses
  // (m sets the lobe frequency; the n2/n3 exponents set how deep the valleys
  // cut). Reads as a maple/fig-family palmate, distinct from the plain ovate.
  lobed: { m: 5, n1: 1.0, n2: 4, n3: 4, axialStretch: 1.1, xScale: 1.06 },
};

/** A leaf placed on the card: its normalised outline, base anchor, uniform scale, tilt. */
interface PlacedLeaf {
  outline: { x: number; y: number }[];
  baseU: number;
  baseV: number;
  scale: number;
  angle: number;
}

/**
 * Fit one leaf outline to fill the card (base near the bottom edge, tip up)
 * with a uniform scale bounded by both card axes, so a broad leaf never clips.
 */
function fitLeafToCard(outline: { x: number; y: number }[], margin = 0.06): PlacedLeaf {
  let minX = Infinity;
  let maxX = -Infinity;
  for (const p of outline) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
  }
  const widthExtent = Math.max(0.02, maxX - minX);
  const vSpan = 1 - 2 * margin; // outline y is already 0..1
  const uSpan = 1 - 2 * margin;
  const scale = Math.min(vSpan, uSpan / widthExtent);
  return { outline, baseU: 0.5, baseV: margin, scale, angle: 0 };
}

/** Build the placed-leaf set for a preset (a single blade, or a needle fan). */
function placeLeavesForPreset(preset: LeafPreset): PlacedLeaf[] {
  if (preset === "needle") {
    // Symmetric fascicle: an odd count fanned about the vertical midrib so the
    // spray fills enough of the card to read as foliage, not one hair.
    const outline = superformulaOutline(LEAF_PRESETS.needle, 120);
    const fitted = fitLeafToCard(outline, 0.05);
    const count = 7;
    return Array.from({ length: count }, (_, k) => {
      const angle = (((k - (count - 1) / 2) / ((count - 1) / 2)) * 0.6); // ±0.6 rad fan
      return { ...fitted, angle, baseV: 0.03 };
    });
  }
  return [fitLeafToCard(superformulaOutline(LEAF_PRESETS[preset], 160))];
}

/**
 * Procedural alpha-cutout texture for foliage cards — zero assets shipped,
 * works on every venue (a DataTexture built from math; React Native has no
 * canvas to paint on). Deterministic per (kind, seed, preset).
 *
 * "blades": tapered grass blades leaning off vertical — for tuft cards.
 * "leaves": a Gielis superformula leaf silhouette — for canopy cards. `preset`
 *   selects the shape (broadleaf / needle fascicle / lobed maple). The cutout
 *   is mirror-symmetric about the midrib, the correct model for a real leaf.
 * RGB is white so material `color` owns the tint; alpha carries the cutout.
 */
export function foliageAlphaTexture(
  kind: "blades" | "leaves",
  seed = 1,
  size = 128,
  preset: LeafPreset = "broadleaf",
): THREE.DataTexture {
  const rng = mulberry32(mix32(seed, kind === "blades" ? 0x9e3779b9 : 0x85ebca6b));
  const data = new Uint8Array(size * size * 4);

  if (kind === "blades") {
    // Each blade: a quadratic centerline x(t) with a width tapering to a tip.
    const blades = Array.from({ length: 9 }, () => ({
      x0: 0.06 + rng() * 0.88,
      lean: (rng() - 0.5) * 0.34,
      w0: 0.028 + rng() * 0.03,
      h: 0.55 + rng() * 0.45,
    }));
    for (let j = 0; j < size; j++) {
      const v = j / (size - 1); // 0 at texture bottom = card root
      for (let i = 0; i < size; i++) {
        const u = i / (size - 1);
        let a = 0;
        for (const b of blades) {
          const t = v / b.h;
          if (t > 1) continue;
          const cx = b.x0 + b.lean * t * t;
          if (Math.abs(u - cx) < b.w0 * (1 - t * 0.92)) { a = 255; break; }
        }
        const o = (j * size + i) * 4;
        data[o] = data[o + 1] = data[o + 2] = 255;
        data[o + 3] = a;
      }
    }
  } else {
    // Gielis superformula leaf silhouette. Rasterise the placed outline(s) by
    // point-in-polygon per texel, then mirror-fold about the midrib so the
    // cutout is exactly bilaterally symmetric (a real leaf is). The `rng` is
    // spent (kept for signature parity with "blades") — the shape is fully
    // determined by the preset, not the seed.
    void rng;
    const leaves = placeLeavesForPreset(preset);
    const half = new Uint8Array(size * size);
    for (let j = 0; j < size; j++) {
      const v = j / (size - 1); // 0 at bottom = card root
      for (let i = 0; i < size; i++) {
        const u = i / (size - 1);
        let hit = false;
        for (const leaf of leaves) {
          // Card UV → leaf-local: undo base translate, tilt, and uniform scale.
          const cu = (u - leaf.baseU) / leaf.scale;
          const cv = (v - leaf.baseV) / leaf.scale;
          const ca = Math.cos(-leaf.angle);
          const sa = Math.sin(-leaf.angle);
          const lx = cu * ca - cv * sa;
          const ly = cu * sa + cv * ca;
          if (pointInPolygon(lx, ly, leaf.outline)) { hit = true; break; }
        }
        if (hit) half[j * size + i] = 1;
      }
    }
    for (let j = 0; j < size; j++) {
      for (let i = 0; i < size; i++) {
        const mirror = size - 1 - i;
        const on = half[j * size + i] || half[j * size + mirror];
        const o = (j * size + i) * 4;
        data[o] = data[o + 1] = data[o + 2] = 255;
        data[o + 3] = on ? 255 : 0;
      }
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

export interface FoliageMaterialOptions {
  map?: THREE.Texture;
  color?: THREE.ColorRepresentation;
  /** Multiply the material tint by the geometry's baked vertex colours. */
  vertexColors?: boolean;
  /** Cutoff. Higher trims more fringe; too high eats thin leaf tips. */
  alphaTest?: number;
  /** Subscribe this material to a wind bus: vertices sway by the geometry's
   * baked `aFlex` attribute (crossQuads/simpleTree bake it). */
  wind?: WindBus;
  /** How hard this species answers the wind, 0..1 scale on flex. Default 1. */
  windResponse?: number;
  /** Cool waxy rim on vertex-coloured grass, 0 = disabled. Default 0. */
  glaucousness?: number;
  /** Procedural blade surface detail, 0 = exact colour no-op. Default 0. */
  veining?: number;
  /** Blend leaf-card normals toward the canopy volume, 0 = disabled. */
  canopyBias?: number;
  /** Canopy-center height above each instance origin. Default 4. */
  canopyHeight?: number;
}

/** `userData` key for the live glaucousness uniform on grass materials. */
export const GLAUCOUSNESS_UNIFORM_KEY = "uGlaucousness";

/** `userData` key for the live procedural blade texture uniform. */
export const VEINING_UNIFORM_KEY = "uVeining";

/** `userData` keys for live canopy sphere-normal uniforms. */
export const CANOPY_BIAS_UNIFORM_KEY = "uCanopyBias";
export const CANOPY_HEIGHT_UNIFORM_KEY = "uCanopyHeight";

/**
 * The canopy center in view space. NodeMaterial applies instancing before it
 * builds material nodes, but does not publish the instance matrix as a global
 * TSL node. Read the current InstancedMesh's matrix buffer while the vertex
 * graph is built, then carry the result to fragments through one varying.
 */
function canopyCenterViewNode(canopyHeight: Node<"float">): Node<"vec3"> {
  return varying(
    Fn((builder) => {
      const object = builder.object as THREE.InstancedMesh;
      const center = vec4(0, canopyHeight, 0, 1);
      if (object.isInstancedMesh && object.instanceMatrix) {
        const instanceMatrix = currentInstanceMatrixNode(object, builder);
        return cameraViewMatrix
          .mul(modelWorldMatrix)
          .mul(instanceMatrix)
          .mul(center)
          .xyz;
      }
      return cameraViewMatrix.mul(modelWorldMatrix).mul(center).xyz;
    })(),
    "vCanopyCenterView",
  ) as Node<"vec3">;
}

/**
 * `userData` key carrying HOW HARD A BUILT MATERIAL ACTUALLY ANSWERS THE WIND.
 *
 * THE SEAM EXISTS BECAUSE THE VALUE IS OTHERWISE UNOBSERVABLE, and that was a
 * written-down blind spot rather than a suspicion: `windResponse` is consumed by
 * `windFoliagePositionNode` and disappears into a TSL node graph, so no readable
 * material property carries it. `vegetation-biome.test.ts` said so in a comment
 * and checked everything else instead — which means a wrapper that zeroed the
 * response on its way through would have passed every check in the repo.
 *
 * It records what was APPLIED, not what was asked for. A material built with no
 * bus answers the wind not at all, so it records 0 however loud its option was —
 * an assertion on this number therefore proves the bus was attached AND the
 * response reached the node, which is the whole point of a seam.
 */
export const WIND_RESPONSE_KEY = "windResponse";

const WEBGL_GRASS_PROGRAM_KEY = "rntf:foliage-grass:w2";
const WEBGL_CANOPY_PROGRAM_KEY = "rntf:foliage-canopy:w3";

const WEBGL_BLADE_TEXTURE_DECLARATIONS = `varying float vBladeU;
uniform float uVeining;

float rntfBladeHash21(vec2 point) {
  vec2 p = fract(point * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float rntfBladeNoise(vec2 point) {
  vec2 cell = floor(point);
  vec2 f = fract(point);
  vec2 eased = f * f * (3.0 - 2.0 * f);
  float a = rntfBladeHash21(cell);
  float b = rntfBladeHash21(cell + vec2(1.0, 0.0));
  float c = rntfBladeHash21(cell + vec2(0.0, 1.0));
  float d = rntfBladeHash21(cell + vec2(1.0, 1.0));
  return mix(mix(a, b, eased.x), mix(c, d, eased.x), eased.y);
}

float rntfBladeFbm01(vec2 point) {
  return clamp(
    (0.5 * rntfBladeNoise(point) + 0.25 * rntfBladeNoise(point * 2.0)) / 0.75,
    0.0,
    1.0
  );
}`;

const WEBGL_BLADE_TEXTURE_APPLY = `float rntfAmount = clamp(uVeining, 0.0, 1.0);
if (rntfAmount > 0.0) {
  float rntfBladeU = vBladeU;
  float rntfBladeV = vSwayFactor;
  float rntfWarp = rntfBladeFbm01(vec2(rntfBladeU * 4.0, rntfBladeV * 6.0));
  float rntfVeinCount = rntfAmount * 10.0 + 7.0;
  float rntfTipFrequency = rntfVeinCount * (1.0 - 0.3 * rntfBladeV);
  float rntfStripeWave = clamp(
    sin(rntfBladeU * rntfTipFrequency * 6.28318530718 + rntfWarp * 1.5) * 0.5 + 0.5,
    0.0,
    1.0
  );
  rntfStripeWave *= rntfStripeWave;
  float rntfStripeContrast = mix(1.0, 1.0 - 0.16 * rntfAmount, rntfStripeWave);
  float rntfStripe = mix(
    1.0,
    rntfStripeContrast,
    smoothstep(0.04, 0.18, rntfBladeV)
  );

  float rntfMidribWidth = 0.06 + 0.05 * (1.0 - rntfBladeV);
  float rntfMidribDistance = clamp(abs(rntfBladeU - 0.5) / rntfMidribWidth, 0.0, 1.0);
  float rntfMidrib = 1.0 - rntfMidribDistance * rntfMidribDistance
    * (3.0 - 2.0 * rntfMidribDistance);
  float rntfMidribMul = mix(1.0, 0.78, rntfMidrib * rntfAmount);

  float rntfFibre = rntfBladeFbm01(vec2(rntfBladeU * 3.0, rntfBladeV * 22.0));
  float rntfFibreMul = mix(1.0, mix(0.92, 1.08, rntfFibre), rntfAmount * 0.5);
  diffuseColor.rgb *= rntfStripe * rntfMidribMul * rntfFibreMul;

  float rntfEdge = smoothstep(0.78, 1.0, abs(rntfBladeU - 0.5) * 2.0);
  float rntfTip = smoothstep(0.80, 1.0, rntfBladeV);
  float rntfDrynessNoise = rntfBladeFbm01(vec2(rntfBladeU * 2.0, rntfBladeV * 8.0));
  float rntfDry = clamp(
    max(rntfEdge, rntfTip) * rntfAmount * (0.6 + 0.4 * rntfDrynessNoise) * 0.5,
    0.0,
    0.55
  );
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.34, 0.27, 0.10), rntfDry);
}`;

function injectAfter(source: string, anchor: string, addition: string): string {
  if (!source.includes(anchor)) {
    throw new Error(`foliageMaterial WebGL shader anchor missing: ${anchor}`);
  }
  return source.replace(anchor, `${anchor}\n${addition}`);
}

/**
 * The classic MeshStandardMaterial path cannot use TSL. Keep its grass changes
 * in one hook so every later WebGL foliage phase extends the same program seam.
 * Exact chunk anchors make an incompatible Three upgrade fail at compile time
 * instead of rendering ordinary card-lit grass without warning.
 */
function installWebGLGrassShader(
  material: THREE.MeshStandardMaterial,
  glaucousness: number,
  veining: number,
): void {
  const glaucousnessUniform = { value: glaucousness };
  const veiningUniform = { value: veining };
  material.userData[GLAUCOUSNESS_UNIFORM_KEY] = glaucousnessUniform;
  material.userData[VEINING_UNIFORM_KEY] = veiningUniform;
  material.customProgramCacheKey = () => WEBGL_GRASS_PROGRAM_KEY;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uGlaucousness = glaucousnessUniform;
    shader.uniforms.uVeining = veiningUniform;
    shader.vertexShader = injectAfter(
      shader.vertexShader,
      "#include <common>",
      "attribute float aFlex;\nattribute float aBladeU;\nvarying float vSwayFactor;\nvarying float vBladeU;\nvarying vec3 vGrassUpView;",
    );
    shader.vertexShader = injectAfter(
      shader.vertexShader,
      "#include <begin_vertex>",
      `vSwayFactor = aFlex;
vBladeU = aBladeU;
vec4 rntfGrassUp = vec4(0.0, 1.0, 0.0, 0.0);
#ifdef USE_BATCHING
rntfGrassUp = batchingMatrix * rntfGrassUp;
#endif
#ifdef USE_INSTANCING
rntfGrassUp = instanceMatrix * rntfGrassUp;
#endif
vGrassUpView = normalize((modelViewMatrix * rntfGrassUp).xyz);`,
    );
    shader.fragmentShader = injectAfter(
      shader.fragmentShader,
      "#include <common>",
      `varying float vSwayFactor;\nvarying vec3 vGrassUpView;\nuniform float uGlaucousness;\n${WEBGL_BLADE_TEXTURE_DECLARATIONS}`,
    );
    // Three applies geometry vertex colours in this chunk. Texture afterwards
    // so the straw target is the final colour on both WebGL and WebGPU.
    shader.fragmentShader = injectAfter(
      shader.fragmentShader,
      "#include <color_fragment>",
      WEBGL_BLADE_TEXTURE_APPLY,
    );
    shader.fragmentShader = injectAfter(
      shader.fragmentShader,
      "#include <normal_fragment_begin>",
      "normal = normalize(mix(normalize(normal), vGrassUpView, 0.65));",
    );
    shader.fragmentShader = injectAfter(
      shader.fragmentShader,
      "#include <lights_fragment_end>",
      `#if NUM_DIR_LIGHTS > 0
for (int rntfLightIndex = 0; rntfLightIndex < NUM_DIR_LIGHTS; rntfLightIndex++) {
  DirectionalLight rntfLight = directionalLights[rntfLightIndex];
  vec3 rntfLightDirection = normalize(rntfLight.direction);
  float rntfWrapDot = (dot(normal, rntfLightDirection) + 0.5) / 1.5;
  float rntfWrapDiffuse = max(rntfWrapDot, 0.0) * max(rntfWrapDot, 0.0);
  float rntfStandardDot = max(dot(normal, rntfLightDirection), 0.0);
  float rntfWrapExtra = (rntfWrapDiffuse - rntfStandardDot * rntfStandardDot) * 0.6;
  reflectedLight.directDiffuse += rntfLight.color * diffuseColor.rgb * max(rntfWrapExtra, 0.0);

  vec3 rntfViewDirection = normalize(vViewPosition);
  float rntfBackDot = max(dot(rntfViewDirection, -rntfLightDirection), 0.0);
  float rntfTranslucency = pow(rntfBackDot, 4.0) * 0.5;
  reflectedLight.directDiffuse += rntfLight.color * vec3(0.55, 0.75, 0.30)
    * rntfTranslucency * vSwayFactor;
}
#endif
{
  vec3 rntfViewDirection = normalize(vViewPosition);
  float rntfFresnel = pow(1.0 - max(dot(normalize(normal), rntfViewDirection), 0.0), 3.0);
  reflectedLight.directSpecular += uGlaucousness * 0.04 * rntfFresnel
    * vec3(0.85, 0.92, 1.0);
}`,
    );
  };
}

/**
 * The still/WebGL canopy twin of `canopyCenterViewNode`. Compute each
 * instance's recipe-relative crown center in the vertex stage, then bias the
 * fragment normal outward from that center. Materials with the default zero
 * bias never install this hook and keep Three's stock program.
 */
function installWebGLCanopyShader(
  material: THREE.MeshStandardMaterial,
  canopyBias: number,
  canopyHeight: number,
): void {
  const biasUniform = { value: canopyBias };
  const heightUniform = { value: canopyHeight };
  material.userData[CANOPY_BIAS_UNIFORM_KEY] = biasUniform;
  material.userData[CANOPY_HEIGHT_UNIFORM_KEY] = heightUniform;
  material.customProgramCacheKey = () => WEBGL_CANOPY_PROGRAM_KEY;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uCanopyBias = biasUniform;
    shader.uniforms.uCanopyHeight = heightUniform;
    shader.vertexShader = injectAfter(
      shader.vertexShader,
      "#include <common>",
      "varying vec3 vCanopyCenterView;\nuniform float uCanopyHeight;",
    );
    shader.vertexShader = injectAfter(
      shader.vertexShader,
      "#include <begin_vertex>",
      `vec4 rntfCanopyCenter = vec4(0.0, uCanopyHeight, 0.0, 1.0);
#ifdef USE_BATCHING
rntfCanopyCenter = batchingMatrix * rntfCanopyCenter;
#endif
#ifdef USE_INSTANCING
rntfCanopyCenter = instanceMatrix * rntfCanopyCenter;
#endif
vCanopyCenterView = (modelViewMatrix * rntfCanopyCenter).xyz;`,
    );
    shader.fragmentShader = injectAfter(
      shader.fragmentShader,
      "#include <common>",
      "varying vec3 vCanopyCenterView;\nuniform float uCanopyBias;",
    );
    shader.fragmentShader = injectAfter(
      shader.fragmentShader,
      "#include <normal_fragment_begin>",
      `vec3 rntfCanopyOutward = normalize(-vViewPosition - vCanopyCenterView);
normal = normalize(mix(normalize(normal), rntfCanopyOutward, clamp(uCanopyBias, 0.0, 1.0)));`,
    );
  };
}

/**
 * The foliage material, and the non-obvious half of why dense vegetation is
 * affordable at all.
 *
 * ALPHA TEST, NOT ALPHA BLEND. Blending is the intuitive choice and it is the
 * expensive one: transparent objects sort every frame, write no depth, and
 * defeat early-Z, so overlapping leaves pay for every layer behind them.
 * Alpha-testing keeps depth writes on and lets the depth buffer reject hidden
 * fragments — which on a tile GPU (every phone, every Apple GPU) is the whole
 * ballgame. DoubleSide because a leaf card has no back.
 */
export function foliageMaterial({
  map,
  color = "#ffffff",
  vertexColors = false,
  alphaTest = 0.42,
  wind,
  windResponse = 1,
  glaucousness = 0,
  veining = 0,
  canopyBias = 0,
  canopyHeight = 4,
}: FoliageMaterialOptions = {}): THREE.Material {
  const props = {
    ...(map ? { map } : {}),
    color,
    vertexColors,
    alphaTest,
    transparent: false,
    depthWrite: true,
    side: THREE.DoubleSide,
    roughness: 0.85,
    metalness: 0,
  };
  if (!wind) {
    const still = new THREE.MeshStandardMaterial(props);
    still.userData[WIND_RESPONSE_KEY] = 0;
    if (vertexColors) installWebGLGrassShader(still, glaucousness, veining);
    else if (canopyBias > 0) installWebGLCanopyShader(still, canopyBias, canopyHeight);
    return still;
  }
  // The node-material twin: same surface response, plus the vertex sway. Kept
  // behind the `wind` option so windless consumers get the classic material.
  const material = new MeshStandardNodeMaterial(props);
  // ONE LOCAL, read twice: the number the node graph swallows is the same
  // number the seam publishes, so a mutation of either is a mutation of both
  // and an absolute assertion on the seam catches it. See WIND_RESPONSE_KEY.
  const response = windResponse;
  material.positionNode = windFoliagePositionNode(wind, response);
  material.userData[WIND_RESPONSE_KEY] = response;

  // Blade clumps are the only vertex-coloured foliage. Keep bark and canopy
  // materials on the standard normal and lighting paths until their separate
  // canopy-normal phase lands.
  if (vertexColors) {
    const upView = grassUpViewNode();
    material.normalNode = mix(normalView, upView, 0.65).normalize();

    const swayFactor = varying(
      attribute("aFlex", "float") as Node<"float">,
      "vSwayFactor",
    );
    const bladeU = varying(
      attribute("aBladeU", "float") as Node<"float">,
      "vBladeU",
    );
    const glaucousnessUniform = uniform(glaucousness).setName("uGlaucousness");
    const veiningUniform = uniform(veining).setName("uVeining");
    material.colorNode = bladeColorNode(bladeU, swayFactor, veiningUniform);
    material.setupLightingModel = () => new GrassLightingModel(
      swayFactor,
      glaucousnessUniform,
    );
    material.userData[GLAUCOUSNESS_UNIFORM_KEY] = glaucousnessUniform;
    material.userData[VEINING_UNIFORM_KEY] = veiningUniform;
  } else if (canopyBias > 0) {
    const bias = uniform(canopyBias).setName("uCanopyBias");
    const height = uniform(canopyHeight).setName("uCanopyHeight");
    const canopyCenterView = canopyCenterViewNode(height);
    const outward = positionView.sub(canopyCenterView).normalize();
    material.normalNode = mix(normalView, outward, bias.clamp(0, 1)).normalize();
    material.userData[CANOPY_BIAS_UNIFORM_KEY] = bias;
    material.userData[CANOPY_HEIGHT_UNIFORM_KEY] = height;
  }
  return material;
}
