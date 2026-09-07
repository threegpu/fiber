import { mulberry32 } from "./detmath";
import { poissonUnitSquare, shuffled } from "./poisson";

// Seam-aware tiling of per-cell Poisson-disk pools (Wei 2008 phase groups).
//
// One cell's Bridson run knows nothing about its neighbours, so two cells
// sampled independently leave ~0.25·√N pairs closer than r along every shared
// border — for trees that is about one overlapping pair per cell, exactly on
// the grid line. The fix is an ORDER: cells are split into four phases such
// that no two neighbours (edge or corner) share one, and a cell is sampled with
// its lower-phase neighbours' FINAL pool points near the border as ghost
// obstacles. Every adjacent pair then has one member that saw the other, so no
// cross-cell pair is closer than r. Phase 0 sees nothing and samples exactly
// as before.
//
// Ghosts are the neighbour's POOL, not what it renders. The rendered set is a
// tier-truncated prefix of the pool, so ghosting on it would make a cell depend
// on its neighbour's LOD tier — and a tier change would reshuffle the cell next
// door. The pool depends only on (seed, radius), so the guarantee holds for any
// pairing of tiers, and the memo key is exactly that.

export type CellPool = readonly (readonly [number, number])[];

// The four phases. Cells that touch, even at a corner, never share one.
export function cellPhase(x: number, y: number): number {
  return (x & 1) | ((y & 1) << 1);
}

const NEIGHBOURS: readonly (readonly [number, number])[] = [
  [-1, -1], [0, -1], [1, -1],
  [-1, 0], [1, 0],
  [-1, 1], [0, 1], [1, 1],
];

// Memo of (cell) → pool, bounded. A phase-3 cell's dependency cone reaches
// three cells out, so without the memo every placement re-runs up to 17
// Bridson samplings. Eviction is safe: a recomputed pool is bit-identical.
export class PoolCache {
  private readonly pools = new Map<string, CellPool>();
  constructor(private readonly limit = 4096) {}

  get(x: number, y: number): CellPool | undefined {
    return this.pools.get(`${x},${y}`);
  }

  set(x: number, y: number, pool: CellPool): void {
    if (this.pools.size >= this.limit) {
      const oldest = this.pools.keys().next().value;
      if (oldest !== undefined) this.pools.delete(oldest);
    }
    this.pools.set(`${x},${y}`, pool);
  }

  get size(): number {
    return this.pools.size;
  }
}

// The shuffled Poisson-disk pool of cell (x, y), consistent with its
// neighbours. `seedAt` is the cell's sampler seed — it must not depend on the
// tier. `radius` is in unit-cell space and must match across the tiling.
// Only integer adds on the ghost path, so it stays Hermes-safe.
export function tiledPool(
  cache: PoolCache,
  seedAt: (x: number, y: number) => number,
  radius: number,
  x: number,
  y: number,
): CellPool {
  const cached = cache.get(x, y);
  if (cached) return cached;

  const phase = cellPhase(x, y);
  const ghosts: [number, number][] = [];
  for (const [dx, dy] of NEIGHBOURS) {
    if (cellPhase(x + dx, y + dy) >= phase) continue;
    // Recursion is bounded by the phase order: 3 → 2 → 1 → 0.
    for (const [u, v] of tiledPool(cache, seedAt, radius, x + dx, y + dy)) {
      const tu = u + dx;
      const tv = v + dy;
      // A ghost farther than r from the square obstructs nothing; the box test
      // over-includes near corners, which only costs a few distance checks.
      if (tu > -radius && tu < 1 + radius && tv > -radius && tv < 1 + radius) {
        ghosts.push([tu, tv]);
      }
    }
  }

  // Stream A seeds the sampler and then the shuffle, in that order — the
  // ghosts consume no randomness, so a phase-0 pool is exactly the untiled one.
  const rng = mulberry32(seedAt(x, y));
  const pool = shuffled(poissonUnitSquare(rng, radius, ghosts), rng);
  cache.set(x, y, pool);
  return pool;
}
