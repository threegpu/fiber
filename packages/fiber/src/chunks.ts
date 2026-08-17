import { useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";

// Generic chunk streaming: ONE grid manager for every world type — heightfield
// terrain, voxel maps, DEM tiles. It owns which chunks exist, their LOD tier,
// and which carry physics; content (meshing, colliders) is the consumer's job.
// Pure bookkeeping — no three.js, no cannon — so any provider can sit behind it.

export interface ChunkDescriptor {
  /** Stable identity: "cx,cz". */
  key: string;
  /** Chunk grid coords; chunk (cx,cz) spans [cx*size, (cx+1)*size) in world XZ. */
  cx: number;
  cz: number;
  /** LOD tier: 0 nearest (full detail), rising with distance. */
  tier: number;
  /** True while the chunk is inside the physics ring around the focus. */
  physics: boolean;
}

export interface ChunkGridOptions {
  /** World size of one chunk edge (meters). */
  chunkSize: number;
  /** Chebyshev radius of chunks kept loaded (default 4 → 9×9). */
  radius?: number;
  /** Extra rings a loaded chunk survives past `radius` before unloading —
   * keeps the boundary from thrashing as the focus wanders (default 1). */
  hysteresis?: number;
  /** Chunks within this radius carry physics colliders (default 1 → 3×3). */
  physicsRadius?: number;
  /** Ring boundaries for LOD tiers: ring <= tiers[i] → tier i, past the last
   * boundary → tiers.length. Default [1, 3] → tiers 0/1/2. */
  tiers?: number[];
  /** Max new chunks mounted per frame — the hitch budget (default 2). */
  budget?: number;
  /** World-space position the grid follows (craft, camera). Read every frame. */
  getFocus: () => { x: number; z: number };
}

/** Ring distance -> LOD tier. Exported because the SPHERE scatter grid needs the
 *  same rule and a second copy of it is a second answer: a plant and the ground
 *  under it dropping detail at different rings is exactly the seam nobody sees
 *  until it is shipped. Rings may be fractional there (the sphere grid walks in
 *  half cells), which this handles without knowing about it. */
export function tierForRing(ring: number, boundaries: number[]): number {
  for (let i = 0; i < boundaries.length; i++) {
    if (ring <= boundaries[i]) return i;
  }
  return boundaries.length;
}

/**
 * The streaming heart: returns the live chunk set, updated as the focus
 * moves. State only changes when membership, tier, or physics flags change,
 * so a steady focus re-renders nothing.
 */
export function useChunkGrid({
  chunkSize,
  radius = 4,
  hysteresis = 1,
  physicsRadius = 1,
  tiers = [1, 3],
  budget = 2,
  getFocus,
}: ChunkGridOptions): ChunkDescriptor[] {
  const [chunks, setChunks] = useState<ChunkDescriptor[]>([]);
  const loaded = useRef(new Map<string, ChunkDescriptor>());

  useFrame(() => {
    const focus = getFocus();
    const fcx = Math.floor(focus.x / chunkSize);
    const fcz = Math.floor(focus.z / chunkSize);
    const map = loaded.current;

    let changed = false;

    // Unload: anything beyond radius + hysteresis.
    for (const [key, chunk] of map) {
      const ring = Math.max(Math.abs(chunk.cx - fcx), Math.abs(chunk.cz - fcz));
      if (ring > radius + hysteresis) {
        map.delete(key);
        changed = true;
      }
    }

    // Wanted set, nearest-first so the budget fills the middle before the rim.
    const missing: Array<{ cx: number; cz: number; ring: number }> = [];
    for (let cx = fcx - radius; cx <= fcx + radius; cx++) {
      for (let cz = fcz - radius; cz <= fcz + radius; cz++) {
        const ring = Math.max(Math.abs(cx - fcx), Math.abs(cz - fcz));
        const key = `${cx},${cz}`;
        const existing = map.get(key);
        if (!existing) {
          missing.push({ cx, cz, ring });
          continue;
        }
        // Already loaded: refresh tier/physics in place when they change.
        const tier = tierForRing(ring, tiers);
        const physics = ring <= physicsRadius;
        if (existing.tier !== tier || existing.physics !== physics) {
          map.set(key, { ...existing, tier, physics });
          changed = true;
        }
      }
    }

    missing.sort((a, b) => a.ring - b.ring);
    for (const { cx, cz, ring } of missing.slice(0, budget)) {
      const key = `${cx},${cz}`;
      map.set(key, {
        key,
        cx,
        cz,
        tier: tierForRing(ring, tiers),
        physics: ring <= physicsRadius,
      });
      changed = true;
    }

    if (changed) setChunks(Array.from(map.values()));
  });

  return chunks;
}
