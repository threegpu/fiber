// detmath — deterministic, cross-engine math for the sim (ONE home).
//
// The mechanics-substrate spec's invariant #4 requires a seeded sim to produce
// the SAME trajectory on every engine, so that `verify_game` (node/V8) can
// adjudicate what a player actually runs (Hermes in the RN app, V8/JSC in the
// browser). Red-team finding F1 proved the naive version is false: IEEE-754
// `+ - * /` and `sqrt` are correctly-rounded and bit-identical everywhere, but
// the transcendentals (`sin/cos/tan/atan2/pow/exp/log`) are NOT — different
// engines ship different libm, they differ by ~1 ULP, and a chaotic sim
// compounds one ULP into a divergent trajectory within a couple of ticks.
//
// The fix, measured and proven in `tools/f1-determinism/` (bit-identical hash
// `d19074f8` across node/V8, Hermes, and JSC on the exact steer that diverged
// with native trig): replace the ~3 misbehaving functions with our own copies
// built from ONLY `+ - * /` and `floor` — operations that already agree on every
// engine. "Standardize the math, not the engine" (the RTS/rollback-netcode
// pattern). This module is that shared math library, and per the Fable
// adjudication (F1 ABSORBED, 2026-07-20) it is the ONLY trig the sim may call —
// a CI gate bans raw `Math.sin/cos/tan/atan2/pow/exp/log` in sim code paths so a
// single stray `Math.sin` cannot silently reinstate the bug.
//
// This module has NO deps (no three, no react, no DOM) — safe to import from
// node (headless verify), workers, and worklet runtimes, exactly like ./noise.
//
// Accuracy vs native, worst-case measured over the full [-PI, PI] reduced range
// (detmath.test.ts): fsin/fcos ~4.5e-4 at the ±PI / ±PI/2 edges where the x^11
// Taylor degrades (~1e-10 near 0), fatan2 ~1.1e-5. 4.5e-4 rad ~ 0.026 deg —
// invisible in a game. Determinism is perfect regardless of accuracy — the
// guarantee is "same answer on every engine," not "matches libm." A tighter
// polynomial would improve accuracy but MUST be re-proven bit-identical across
// node/Hermes/JSC (the harness) before landing, or it voids the F1 guarantee.

export const PI = 3.141592653589793;
export const TWO_PI = 6.283185307179586;
export const HALF_PI = 1.5707963267948966;

/**
 * sin(x), bit-identical across V8/Hermes/JSC. Range-reduce to [-PI, PI] with an
 * exact `floor`, then an odd Taylor series to x^11 (~1e-10 over the reduced
 * range). Built from only `+ - * /` and `Math.floor`.
 */
export function fsin(x: number): number {
  // range-reduce to [-PI, PI] with floor (exact) — pure arithmetic, no library
  const k = Math.floor((x + PI) / TWO_PI);
  x = x - k * TWO_PI;
  const x2 = x * x;
  return x * (1 + x2 * (-1 / 6 + x2 * (1 / 120 + x2 * (-1 / 5040 + x2 * (1 / 362880 + x2 * (-1 / 39916800))))));
}

/** cos(x) = sin(x + PI/2). Derived, so a hair looser than fsin (3.3e-5); a
 *  dedicated polynomial would tighten it. Polish, not correctness. */
export function fcos(x: number): number {
  return fsin(x + HALF_PI);
}

/** tan(x) = sin/cos. Undefined (returns ±Infinity, as native) near PI/2 + nPI;
 *  the sim should prefer atan2/steer shapes over tan for that reason. */
export function ftan(x: number): number {
  return fsin(x) / fcos(x);
}

/** atan(z), minimax polynomial on |z|<=1; reduces |z|>1 via atan(z) = PI/2 - atan(1/z). */
export function fatan(z: number): number {
  let neg = false;
  if (z < 0) { neg = true; z = -z; }
  let inv = false;
  if (z > 1) { inv = true; z = 1 / z; }
  const z2 = z * z;
  let a = z * (0.9998660 + z2 * (-0.3302995 + z2 * (0.1801410 + z2 * (-0.0851330 + z2 * 0.0208351))));
  if (inv) a = HALF_PI - a;
  return neg ? -a : a;
}

/** atan2(y, x), full-quadrant, bit-identical across engines. The steering/aim
 *  primitive: "point at a target" is fatan2(dz, dx). */
export function fatan2(y: number, x: number): number {
  if (x > 0) return fatan(y / x);
  if (x < 0) return y >= 0 ? fatan(y / x) + PI : fatan(y / x) - PI;
  if (y > 0) return HALF_PI;
  if (y < 0) return -HALF_PI;
  return 0;
}

/**
 * hypot(...args), deterministic. `Math.hypot` is spec'd as implementation-
 * approximated (it does engine-dependent overflow-avoidance scaling) and is NOT
 * bit-identical across engines — same F1 bug class as the transcendentals. This
 * is the naive length: `sqrt(sum of squares)`, all correctly-rounded/exact IEEE
 * ops summed in written order, so bit-identical everywhere (the harness "basic"
 * scenario proved this class). Tradeoff vs Math.hypot: no overflow guard, so it
 * can overflow for astronomically large inputs — a non-issue for bounded game
 * world coordinates, and determinism is the point.
 */
export function fhypot(...args: number[]): number {
  let sum = 0;
  for (let i = 0; i < args.length; i++) sum += args[i] * args[i];
  return Math.sqrt(sum);
}

/**
 * mulberry32 — the sanctioned seeded RNG. Integer ops only (`Math.imul`, shifts,
 * `>>> 0`), provably cross-engine stable. Invariant #4 says "seeded RNG only":
 * the sim NEVER reads `Math.random()` (unseeded, non-reproducible) — it draws
 * from one of these, seeded from the content-derived game id. Returns a function
 * yielding floats in [0, 1).
 */
export function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return function () {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * seed01 — a stable hash of an integer into [0, 1]. Integer ops only
 * (`Math.imul`, `>>> 0`) then one exact float divide, so it is provably
 * cross-engine stable (the same wall mulberry32 stands on). Unlike an RNG it
 * carries NO state: the SAME integer always yields the SAME value — it turns a
 * per-entity ordinal into a fixed "personality" (a slot, a phase, a pace) with
 * no storage. The sim's per-entity behavior variation (patrol phase, wander
 * heading, orbit angle) is seeded from this, never from `Math.random`.
 *
 * VERBATIM contract: this is the single source of truth. The koota sim
 * (game/systems.ts) imports THIS — the two sims must agree bit-for-bit, so
 * there is exactly one implementation. Do not fork it. The divide is by
 * 2^32 - 1 (not 2^32): the koota reference's exact shape, preserved.
 *
 * RANGE is the CLOSED interval [0, 1]: because the divisor is 2^32 - 1, the hash
 * 0xFFFFFFFF maps to EXACTLY 1.0. Every current caller does pure arithmetic on the
 * result (angles, radii, headings), so this is benign — but a future caller MUST
 * NOT assume a half-open [0, 1): `array[floor(s * N)]` can index N (out of bounds).
 */
export function seed01(e: number): number {
  return (Math.imul(e ^ 0x9e3779b9, 2654435761) >>> 0) / 4294967295;
}

/** The decorrelating xor applied to an ordinal to draw a SECOND independent
 *  seed from the same entity: `s = seed01(i)`, `s2 = seed01(i ^ SEED_XOR)`.
 *  A fixed constant (koota's), never a knob. */
export const SEED_XOR = 0x5bd1e995;

/**
 * mix32 — a splitmix32-style hash of TWO u32s into one u32. Integer ops only
 * (`Math.imul`, shifts, `>>> 0`), so it is provably cross-engine stable — the same
 * wall seed01/mulberry32 stand on, and it goes into the V8==Hermes==JSC hash lane.
 *
 * This is the LINEAGE-SEEDING primitive (P4d-2): seed identity from ancestry, not
 * birth time. A doc-root entity keys `mix32(DOC_SALT, docOrdinal)`; a runtime spawn
 * keys `mix32(parent.seedKey, parent.spawnCount++)`. One function for both so a
 * doc key and a child key can never be derived by two subtly different mixes (the
 * precondition contract's "doc-key + child-key share ONE function").
 *
 * ASYMMETRIC by construction: `mix32(a, b) !== mix32(b, a)` (the two operands enter
 * through different mix stages), so a parent's k-th child and a k-th parent's child
 * do not collide. Fully wrapping (`>>> 0` after every step), so overflow is defined
 * (u32 wrap) and pairs with the caller's anti-fork-bomb spawn cap.
 */
export function mix32(a: number, b: number): number {
  let x = (a + 0x9e3779b9) >>> 0;
  x = (x ^ Math.imul((b + 0x9e3779b9) >>> 0, 0x85ebca6b)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x21f0aaad) >>> 0;
  x = Math.imul(x ^ (x >>> 15), 0x735a2d97) >>> 0;
  return (x ^ (x >>> 15)) >>> 0;
}

/** The domain-separation salt for DOC-ROOT seed keys: `seedKey = mix32(DOC_SALT,
 *  docOrdinal)`. Keeps a doc root's key in a disjoint region from any lineage child
 *  key (a child of key K is `mix32(K, n)`, never `mix32(DOC_SALT, n)`), so the two
 *  populations cannot alias. A fixed constant, never a knob. `docOrdinal` is the
 *  entity's index in the DOC's entity list — computed from the doc alone, never from
 *  load/spawn/registration order — so both sims derive identical doc-root keys. */
export const DOC_SALT = 0x0d0c5eed;

// NOTE: pow/exp/log are deliberately absent. The harness proved fsin/fcos/fatan2
// bit-identical; it did NOT measure pow/exp/log. Adding an unproven `fexp` would
// fake the guarantee. The CI gate bans raw Math.pow/exp/log in sim paths so the
// wall is loud: the first atom that genuinely needs one gets a measured,
// cross-engine-proven implementation added HERE, next to its evidence — not a
// silent Math.pow that voids the determinism gate.
