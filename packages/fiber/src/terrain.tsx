import { useEffect, useMemo } from "react";
import * as THREE from "three/webgpu";
import type * as CANNON from "cannon-es";

import { useChunkGrid, type ChunkDescriptor } from "./chunks";
import { definePlugin, Plugin, useOptionalRegistry, type ChannelValue } from "./plugin";

// Terrain system: a HeightProvider is the single source of truth, and both
// the render mesh and the (optional) cannon-es Heightfield are built by
// sampling it — so they can never drift out of sync. Physics is a peer
// concern: omit `world` and this is a pure render component. cannon-es is an
// optional peer dependency: the import above is type-only (erased at
// compile), and the value require sits in a try/catch inside `world`-gated
// paths — Metro only treats a dependency as optional when the require is
// syntactically inside a try block (catalog #48). A top-level value import
// would make Metro demand the package even for render-only apps.

function requireCannon(): typeof import("cannon-es") {
  try {
    return require("cannon-es");
  } catch {
    throw new Error(
      "[@react-native-three/fiber] a physics `world` was passed but cannon-es is not installed — npm install cannon-es",
    );
  }
}

// Ground collision group — rays from the hover craft hit this; the craft body
// excludes it so the springs (not box collision) define its height.
export const GROUND_GROUP = 2;

// The height field source of truth and its noise implementation live in
// ./noise (workletized, dependency-free — the voxel offload runs the same
// code on a second Hermes runtime). Re-exported here because this subpath
// is their long-standing public home.
export { NoiseProvider, quantileHeight, type HeightProvider } from "./noise";
import { type HeightProvider } from "./noise";

// ── Plugin channels: terrain publishes height + normal ──────────────────────
// Terrain is the canonical `height` provider. Consumers (scatter placement,
// water shore, grass later) read the capability by token instead of taking a
// HeightProvider prop, so swapping terrain for planet re-wires them for free.
// Registered only inside a <PluginScope> (useOptionalRegistry) — a standalone
// <ChunkedTerrain> still renders, it just publishes no channel.

/** TSL displacement is a later item; v1.0 consumers are all CPU. */
export const TerrainPlugin = definePlugin({
  name: "terrain",
  provides: {
    height: { cpu: "(x: number, z: number) => number", required: true },
    normal: { cpu: "(x: number, z: number) => Vector3" },
  },
  renderPass: "opaque",
});

// Normal sampling offset (m), fixed across LODs. SHARED by the channel normal
// (terrainNormalAt) and the chunk mesh (buildTerrainChunkGeometry) so the two
// can never drift on eps — a consumer orienting to the channel normal sits flush
// on the drawn ground. terrain-plugin.test.tsx binds the two OUTPUTS, so the
// formulas can't silently diverge either.
export const NORMAL_EPS = 0.75;

// Provider-derivative normal, central differences at NORMAL_EPS — the same
// offset the chunk mesh uses, so the channel normal is the mesh normal.
export function terrainNormalAt(provider: HeightProvider, x: number, z: number): THREE.Vector3 {
  const eps = NORMAL_EPS;
  const dhdx = (provider.heightAt(x + eps, z) - provider.heightAt(x - eps, z)) / (2 * eps);
  const dhdz = (provider.heightAt(x, z + eps) - provider.heightAt(x, z - eps)) / (2 * eps);
  const inv = 1 / Math.hypot(dhdx, 1, dhdz);
  return new THREE.Vector3(-dhdx * inv, inv, -dhdz * inv);
}

/** The bound channel values for a provider. Pure and exported so the height ↔
 *  provider agreement is checkable without a renderer. */
export function terrainChannelValues(provider: HeightProvider): Record<string, ChannelValue> {
  // Per-value cast at this boundary: ChannelValue.cpu is (...args: unknown[]) =>
  // unknown, and a typed (x, z) => number is not assignable under strict variance.
  // Cast each cpu, NOT the whole object, so a wrong return type or a typo'd
  // channel key still type-checks. Same friction Ocean's no-arg height() sidesteps.
  return {
    height: { cpu: ((x: number, z: number) => provider.heightAt(x, z)) as ChannelValue["cpu"] },
    normal: { cpu: ((x: number, z: number) => terrainNormalAt(provider, x, z)) as ChannelValue["cpu"] },
  };
}

/**
 * Publishes terrain's height + normal channels when composed inside a
 * <PluginScope>. Mount it beside any terrain mesh — <ChunkedTerrain> already
 * does. Standalone (no scope) it renders nothing and registers nothing.
 */
export function TerrainHeightChannel({ provider }: { provider: HeightProvider }) {
  const registry = useOptionalRegistry();
  const values = useMemo(() => terrainChannelValues(provider), [provider]);
  if (!registry) return null;
  return <Plugin def={TerrainPlugin} values={values} />;
}

// ── <Terrain>: one chunk, render mesh + physics heightfield from the provider ──
export interface TerrainProps {
  /** Physics world. Omit for a render-only terrain (look-dev scenes). */
  world?: CANNON.World;
  provider: HeightProvider;
  size?: number; // world meters across
  segments?: number; // grid resolution
  /** When given, shoreline vertices near this height get a sand band. */
  waterLevel?: number;
}

export function Terrain({ world, provider, size = 220, segments = 120, waterLevel }: TerrainProps) {
  const geometry = useMemo(() => {
    const g = new THREE.PlaneGeometry(size, size, segments, segments);
    g.rotateX(-Math.PI / 2); // lay flat: plane XY -> world XZ
    const pos = g.attributes.position;
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      const h = provider.heightAt(pos.getX(i), pos.getZ(i));
      pos.setY(i, h);
      if (h < min) min = h;
      if (h > max) max = h;
    }
    pos.needsUpdate = true;
    g.computeVertexNormals();

    // Height + slope vertex colors so the relief reads without any texture:
    // grass in the valleys, rising to pale rock on the peaks, and exposed rock
    // on steep faces regardless of height. Normalized against actual min/max so
    // it's provider-agnostic.
    const nrm = g.attributes.normal;
    const colors = new Float32Array(pos.count * 3);
    const grass = new THREE.Color("#4a6b3a");
    const dry = new THREE.Color("#8a8a5a");
    const peak = new THREE.Color("#cfcaba");
    const rock = new THREE.Color("#6b5a48");
    const sand = new THREE.Color("#cdbd8f");
    const c = new THREE.Color();
    const range = Math.max(max - min, 1e-3);
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      const t = (y - min) / range; // 0 valley .. 1 peak
      if (t < 0.5) c.copy(grass).lerp(dry, THREE.MathUtils.smoothstep(t, 0.15, 0.5));
      else c.copy(dry).lerp(peak, THREE.MathUtils.smoothstep(t, 0.5, 0.9));
      const steep = 1 - nrm.getY(i); // 0 flat .. 1 vertical
      c.lerp(rock, THREE.MathUtils.smoothstep(steep, 0.35, 0.65));
      // Beach: fade to sand approaching the waterline (and below it, so the
      // lakebed shallows read as sand through the surf line).
      if (waterLevel !== undefined) {
        c.lerp(sand, 1 - THREE.MathUtils.smoothstep(y, waterLevel + 0.2, waterLevel + 1.8));
      }
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }
    g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    return g;
  }, [provider, size, segments, waterLevel]);

  useEffect(() => {
    if (!world) return;
    // cannon Heightfield: matrix[i][j], i along local +X, j along local +Y,
    // height along local +Z. Rotating the body -90deg about X maps local
    // (x,y,z) -> world (x, z, -y), so with position (-size/2, 0, size/2) the
    // grid spans world X in [-s/2, s/2] and world Z in [s/2, -s/2]. Sample the
    // provider at those exact world coords so it matches the render mesh.
    const n = segments + 1;
    const elementSize = size / segments;
    const matrix: number[][] = [];
    for (let i = 0; i < n; i++) {
      const row: number[] = [];
      const worldX = -size / 2 + i * elementSize;
      for (let j = 0; j < n; j++) {
        const worldZ = size / 2 - j * elementSize;
        row.push(provider.heightAt(worldX, worldZ));
      }
      matrix.push(row);
    }
    const { Body, Heightfield } = requireCannon();
    const body = new Body({ mass: 0, collisionFilterGroup: GROUND_GROUP });
    body.addShape(new Heightfield(matrix, { elementSize }));
    body.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    body.position.set(-size / 2, 0, size / 2);
    world.addBody(body);
    return () => {
      world.removeBody(body);
    };
  }, [world, provider, size, segments]);

  return (
    <mesh geometry={geometry} receiveShadow>
      <meshStandardMaterial vertexColors roughness={0.95} metalness={0} />
    </mesh>
  );
}

// ── Chunked terrain: the provider goes infinite ────────────────────────────
// The generic grid (src/chunks.ts) decides WHICH chunks exist; this section
// knows how to turn a HeightProvider chunk into a mesh + optional collider.

const CHUNK_COLORS = {
  grass: new THREE.Color("#4a6b3a"),
  dry: new THREE.Color("#8a8a5a"),
  peak: new THREE.Color("#cfcaba"),
  rock: new THREE.Color("#6b5a48"),
  sand: new THREE.Color("#cdbd8f"),
};

export interface TerrainShadingOptions {
  /** Global height range for the color ramp. Per-chunk normalization would
   * seam at borders, so chunks share one range (derive once for the world). */
  heightRange: [number, number];
  waterLevel?: number;
}

/**
 * One chunk's geometry, seam-free by construction:
 * - Heights are sampled on the GLOBAL lattice (world coords computed from
 *   integer lattice indices), so adjacent same-tier chunks share bit-identical
 *   edge vertices.
 * - Normals come from provider finite differences at a fixed epsilon —
 *   independent of mesh resolution, so lighting is continuous across chunk
 *   borders and LOD tiers.
 * - A skirt ring drops from every edge to hide the stair-step cracks where
 *   different LOD tiers meet.
 */
export function buildTerrainChunkGeometry(
  provider: HeightProvider,
  cx: number,
  cz: number,
  chunkSize: number,
  segments: number,
  shading: TerrainShadingOptions,
  skirtDepth = 3,
): THREE.BufferGeometry {
  const n = segments + 1;
  const step = chunkSize / segments;
  const [minH, maxH] = shading.heightRange;
  const range = Math.max(maxH - minH, 1e-3);
  const eps = NORMAL_EPS; // shared with terrainNormalAt (the channel normal)

  const gridCount = n * n;
  const skirtCount = n * 4;
  const positions = new Float32Array((gridCount + skirtCount) * 3);
  const normals = new Float32Array((gridCount + skirtCount) * 3);
  const colors = new Float32Array((gridCount + skirtCount) * 3);
  const index: number[] = [];

  const c = new THREE.Color();
  const writeVertex = (v: number, x: number, z: number, drop: number) => {
    const h = provider.heightAt(x, z);
    positions[v * 3] = x;
    positions[v * 3 + 1] = h - drop;
    positions[v * 3 + 2] = z;

    // Provider-derivative normal (central differences).
    const dhdx = (provider.heightAt(x + eps, z) - provider.heightAt(x - eps, z)) / (2 * eps);
    const dhdz = (provider.heightAt(x, z + eps) - provider.heightAt(x, z - eps)) / (2 * eps);
    const inv = 1 / Math.hypot(dhdx, 1, dhdz);
    normals[v * 3] = -dhdx * inv;
    normals[v * 3 + 1] = inv;
    normals[v * 3 + 2] = -dhdz * inv;

    // Same ramp as <Terrain>, against the global range.
    const t = (h - minH) / range;
    if (t < 0.5) c.copy(CHUNK_COLORS.grass).lerp(CHUNK_COLORS.dry, THREE.MathUtils.smoothstep(t, 0.15, 0.5));
    else c.copy(CHUNK_COLORS.dry).lerp(CHUNK_COLORS.peak, THREE.MathUtils.smoothstep(t, 0.5, 0.9));
    const steep = 1 - inv; // inv == normal.y
    c.lerp(CHUNK_COLORS.rock, THREE.MathUtils.smoothstep(steep, 0.35, 0.65));
    if (shading.waterLevel !== undefined) {
      c.lerp(
        CHUNK_COLORS.sand,
        1 - THREE.MathUtils.smoothstep(h, shading.waterLevel + 0.2, shading.waterLevel + 1.8),
      );
    }
    colors[v * 3] = c.r;
    colors[v * 3 + 1] = c.g;
    colors[v * 3 + 2] = c.b;
  };

  // Main grid on the global lattice.
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const x = (cx * segments + i) * step;
      const z = (cz * segments + j) * step;
      writeVertex(j * n + i, x, z, 0);
    }
  }
  for (let j = 0; j < segments; j++) {
    for (let i = 0; i < segments; i++) {
      const a = j * n + i;
      const b = a + 1;
      const d = a + n;
      const e = d + 1;
      index.push(a, d, b, b, d, e);
    }
  }

  // Skirts: one dropped ring per side (n vertices each, shared between
  // adjacent quads). Normals/colors recompute to the same values as the edge
  // vertex above, so the wall shades like the terrain and reads as a crease.
  // Quads are double-wound — skirts are tiny and this makes them visible
  // from outside on every side without per-side winding gymnastics.
  let v = gridCount;
  const buildSkirt = (
    topAt: (k: number) => number,
    xAt: (k: number) => number,
    zAt: (k: number) => number,
  ) => {
    const start = v;
    for (let k = 0; k < n; k++) {
      writeVertex(v, xAt(k), zAt(k), skirtDepth);
      v += 1;
    }
    for (let k = 0; k < segments; k++) {
      const t0 = topAt(k);
      const t1 = topAt(k + 1);
      const d0 = start + k;
      const d1 = start + k + 1;
      index.push(t0, t1, d0, t1, d1, d0);
      index.push(t0, d0, t1, t1, d0, d1);
    }
  };
  const xOf = (k: number) => (cx * segments + k) * step;
  const zOf = (k: number) => (cz * segments + k) * step;
  buildSkirt((k) => k, xOf, () => zOf(0)); // north (j = 0)
  buildSkirt((k) => segments * n + k, xOf, () => zOf(segments)); // south
  buildSkirt((k) => k * n, () => xOf(0), zOf); // west (i = 0)
  buildSkirt((k) => k * n + segments, () => xOf(segments), zOf); // east

  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  g.setIndex(index);
  return g;
}

interface TerrainChunkProps {
  descriptor: ChunkDescriptor;
  provider: HeightProvider;
  world?: CANNON.World;
  chunkSize: number;
  /** Tier-0 segment count; each tier halves it (min 8). */
  segments: number;
  shading: TerrainShadingOptions;
  material: THREE.Material;
}

function TerrainChunk({
  descriptor,
  provider,
  world,
  chunkSize,
  segments,
  shading,
  material,
}: TerrainChunkProps) {
  const { cx, cz, tier, physics } = descriptor;
  const tierSegments = Math.max(8, segments >> tier);

  const geometry = useMemo(
    () => buildTerrainChunkGeometry(provider, cx, cz, chunkSize, tierSegments, shading),
    [provider, cx, cz, chunkSize, tierSegments, shading],
  );
  useEffect(() => () => geometry.dispose(), [geometry]);


  // Physics heightfield, attached only while the grid flags this chunk. Always
  // built at full resolution — physics only exists near the focus anyway.
  useEffect(() => {
    if (!world || !physics) return;
    const nP = segments + 1;
    const el = chunkSize / segments;
    const x0 = cx * chunkSize;
    const z0 = cz * chunkSize;
    const matrix: number[][] = [];
    for (let i = 0; i < nP; i++) {
      const row: number[] = [];
      const worldX = x0 + i * el;
      for (let j = 0; j < nP; j++) {
        const worldZ = z0 + chunkSize - j * el;
        row.push(provider.heightAt(worldX, worldZ));
      }
      matrix.push(row);
    }
    const { Body, Heightfield } = requireCannon();
    const body = new Body({ mass: 0, collisionFilterGroup: GROUND_GROUP });
    body.addShape(new Heightfield(matrix, { elementSize: el }));
    body.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    body.position.set(x0, 0, z0 + chunkSize);
    world.addBody(body);
    return () => {
      world.removeBody(body);
    };
  }, [world, physics, provider, cx, cz, chunkSize, segments]);

  return <mesh geometry={geometry} material={material} receiveShadow />;
}

export interface ChunkedTerrainProps {
  provider: HeightProvider;
  /** Physics world; colliders attach to chunks inside `physicsRadius`. */
  world?: CANNON.World;
  /** World position the terrain streams around — the craft, the camera. */
  getFocus: () => { x: number; z: number };
  chunkSize?: number;
  /** Tier-0 segments per chunk (halved per LOD tier). */
  segments?: number;
  radius?: number;
  physicsRadius?: number;
  /** Ring boundaries for LOD tiers (see useChunkGrid). */
  tiers?: number[];
  budget?: number;
  waterLevel?: number;
  /** Global color-ramp range; derived from a coarse provider sweep if omitted. */
  heightRange?: [number, number];
}

/** Infinite terrain: the provider, streamed in chunks around a focus. */
export function ChunkedTerrain({
  provider,
  world,
  getFocus,
  chunkSize = 128,
  segments = 64,
  radius = 4,
  physicsRadius = 1,
  tiers,
  budget,
  waterLevel,
  heightRange,
}: ChunkedTerrainProps) {
  const chunks = useChunkGrid({ chunkSize, radius, physicsRadius, tiers, budget, getFocus });

  const shading = useMemo<TerrainShadingOptions>(() => {
    if (heightRange) return { heightRange, waterLevel };
    // Coarse sweep for the global ramp range — one-time, provider-agnostic.
    let min = Infinity;
    let max = -Infinity;
    const sweep = chunkSize * (radius + 1);
    for (let x = -sweep; x <= sweep; x += chunkSize / 8) {
      for (let z = -sweep; z <= sweep; z += chunkSize / 8) {
        const h = provider.heightAt(x, z);
        if (h < min) min = h;
        if (h > max) max = h;
      }
    }
    return { heightRange: [min, max], waterLevel };
  }, [provider, heightRange, waterLevel, chunkSize, radius]);

  const material = useMemo(
    () => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 }),
    [],
  );
  useEffect(() => () => material.dispose(), [material]);

  return (
    <>
      <TerrainHeightChannel provider={provider} />
      {chunks.map((descriptor) => (
        <TerrainChunk
          key={`${descriptor.key}:${descriptor.tier}`}
          descriptor={descriptor}
          provider={provider}
          world={world}
          chunkSize={chunkSize}
          segments={segments}
          shading={shading}
          material={material}
        />
      ))}
    </>
  );
}
