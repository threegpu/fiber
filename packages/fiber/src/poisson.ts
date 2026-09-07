// Calibrated against 500 seeds at counts 20, 100, and 400 with oversample 1.35.
const K = 0.7;
const ATTEMPTS = 30;

// Bridson sampling in generation order. Ghosts obstruct but never grow the pool.
export function poissonUnitSquare(
  rng: () => number,
  radius: number,
  ghosts: readonly (readonly [number, number])[] = [],
): [number, number][] {
  const radiusSquared = radius * radius;
  if (!Number.isFinite(radius) || radius <= 0 || radiusSquared === 0) {
    throw new RangeError("radius must be positive, finite, and have a nonzero square");
  }

  const cellSize = radius / Math.SQRT2;
  // Sparse rows also accommodate ghosts outside the square without clamping them.
  // Samples occupy distinct cells; arbitrary ghosts may share a cell.
  const grid = new Map<number, Map<number, (readonly [number, number])[]>>();
  const points: [number, number][] = [];
  const active: [number, number][] = [];

  function occupy(point: readonly [number, number]): void {
    const x = Math.floor(point[0] / cellSize);
    const y = Math.floor(point[1] / cellSize);
    let row = grid.get(y);
    if (!row) grid.set(y, (row = new Map()));
    const cell = row.get(x);
    if (cell) cell.push(point);
    else row.set(x, [point]);
  }

  function available(u: number, v: number): boolean {
    if (!(u >= 0 && u < 1 && v >= 0 && v < 1)) return false;
    const x = Math.floor(u / cellSize);
    const y = Math.floor(v / cellSize);
    for (let j = -2; j <= 2; j++) {
      const row = grid.get(y + j);
      if (!row) continue;
      for (let i = -2; i <= 2; i++) {
        const cell = row.get(x + i);
        if (!cell) continue;
        for (const point of cell) {
          const dx = u - point[0];
          const dy = v - point[1];
          if (dx * dx + dy * dy < radiusSquared) return false;
        }
      }
    }
    return true;
  }

  function add(u: number, v: number): void {
    const point: [number, number] = [u, v];
    points.push(point);
    active.push(point);
    occupy(point);
  }

  for (const ghost of ghosts) occupy(ghost);

  // Bound initialization too: ghosts can cover the entire domain.
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const u = rng();
    const v = rng();
    if (available(u, v)) {
      add(u, v);
      break;
    }
  }

  while (active.length > 0) {
    const index = Math.floor(rng() * active.length);
    const origin = active[index];
    let found = false;
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const dx = (rng() * 4 - 2) * radius;
      const dy = (rng() * 4 - 2) * radius;
      const distanceSquared = dx * dx + dy * dy;
      if (!(radiusSquared <= distanceSquared && distanceSquared < 4 * radiusSquared)) continue;
      const u = origin[0] + dx;
      const v = origin[1] + dy;
      if (!available(u, v)) continue;
      add(u, v);
      found = true;
      break;
    }
    if (!found) {
      active[index] = active[active.length - 1];
      active.pop();
    }
  }
  return points;
}

// Deterministic Fisher-Yates using `rng`. THE PLUGGABLE ORDERING: a truncated
// prefix of a shuffled Poisson-disk set is spatially uniform and still keeps the
// min-distance, whereas a prefix of Bridson's generation order is a connected
// blob, so an LOD tier that keeps only the first N would clump. Swap this one
// function for progressive elimination (Yuksel) to get an optimal prefix;
// nothing else has to change. Only Math.floor here, so it stays Hermes-safe.
export function shuffled<T>(items: readonly T[], rng: () => number): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const swap = out[i];
    out[i] = out[j];
    out[j] = swap;
  }
  return out;
}

// Empirical pool-size margin; finite random sampling cannot guarantee a count.
export function poissonRadius(count: number, oversample = 1.35): number {
  if (count <= 0) return 1;
  if (!Number.isFinite(count) || !Number.isFinite(oversample) || oversample <= 0) {
    throw new RangeError("count and oversample must be positive and finite");
  }
  return Math.sqrt(K / (oversample * count));
}
