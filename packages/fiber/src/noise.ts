// Deterministic hash-based value noise + fbm. Pure JS, Hermes-safe, no deps.
// Every function here is a worklet: the voxel offload path runs them on a
// second Hermes runtime (react-native-worklets), and the same code runs
// synchronously on the JS thread everywhere else. Keep this module free of
// three.js, react, and class state — plain data in, numbers out.

// The 1013904223 constant keeps the origin off the lattice's fixed point —
// without it hash2(0,0) is exactly 0, which pinned the terrain to its global
// minimum right where everything spawns and skewed the whole field low. It is
// not a seed; it is the same for every world.
//
// `salt` is the actual seed, and it picks WHICH landscape: it shifts the lattice's hash, so two salts are
// unrelated fields rather than the same field scaled. Salt 0 is ARITHMETICALLY
// IDENTITY — `salt * 2246822519` is exactly 0, so the expression reduces to the
// original integer math bit for bit. That is what let seed become a real seed
// without moving the default field or invalidating a single stored hash.
export function hash2(ix: number, iz: number, salt = 0): number {
  "worklet";
  let h = (ix * 374761393 + iz * 668265263 + 1013904223 + salt * 2246822519) | 0;
  h = (h ^ (h >> 13)) * 1274126177;
  return ((h ^ (h >> 16)) >>> 0) / 4294967295;
}

export function smooth(t: number): number {
  "worklet";
  return t * t * (3 - 2 * t);
}

export function valueNoise(x: number, z: number, salt = 0): number {
  "worklet";
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const a = hash2(ix, iz, salt);
  const b = hash2(ix + 1, iz, salt);
  const c = hash2(ix, iz + 1, salt);
  const d = hash2(ix + 1, iz + 1, salt);
  const u = smooth(fx);
  const v = smooth(fz);
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v; // 0..1
}

export function hash3(ix: number, iy: number, iz: number): number {
  "worklet";
  let h = (ix * 374761393 + iy * 2246822519 + iz * 668265263 + 1013904223) | 0;
  h = (h ^ (h >> 13)) * 1274126177;
  return ((h ^ (h >> 16)) >>> 0) / 4294967295;
}

/** Trilinear 3D value noise, salted so independent fields don't correlate. */
export function noise3(
  x: number,
  y: number,
  z: number,
  scale: number,
  salt: number,
): number {
  "worklet";
  const sx = x * scale;
  const sy = y * scale;
  const sz = z * scale;
  const ix = Math.floor(sx);
  const iy = Math.floor(sy);
  const iz = Math.floor(sz);
  const fx = sx - ix;
  const fy = sy - iy;
  const fz = sz - iz;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const w = fz * fz * (3 - 2 * fz);
  const s = salt * 7349;
  const n000 = hash3(ix + s, iy, iz);
  const n100 = hash3(ix + 1 + s, iy, iz);
  const n010 = hash3(ix + s, iy + 1, iz);
  const n110 = hash3(ix + 1 + s, iy + 1, iz);
  const n001 = hash3(ix + s, iy, iz + 1);
  const n101 = hash3(ix + 1 + s, iy, iz + 1);
  const n011 = hash3(ix + s, iy + 1, iz + 1);
  const n111 = hash3(ix + 1 + s, iy + 1, iz + 1);
  const x00 = n000 + (n100 - n000) * u;
  const x10 = n010 + (n110 - n010) * u;
  const x01 = n001 + (n101 - n001) * u;
  const x11 = n011 + (n111 - n011) * u;
  const y0 = x00 + (x10 - x00) * v;
  const y1 = x01 + (x11 - x01) * v;
  return y0 + (y1 - y0) * w; // 0..1
}

/** Voronoi (cellular) noise: scatter one point per lattice cell, return the
 * distance to the nearest one across the 3x3 neighborhood. Pockmarked and
 * cracked where value noise is rolling — a different character from the same
 * hash. 0..1 (the true max over 9 cells is ~1.5, clamped). */
export function voronoiNoise(x: number, z: number, salt = 0): number {
  "worklet";
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  let best = 8;
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const cx = ix + i;
      const cz = iz + j;
      // Two decorrelated hashes place the cell's point inside the cell.
      const px = i + hash2(cx, cz, salt);
      const pz = j + hash2(cx + 9871, cz - 3499, salt);
      const ddx = px - fx;
      const ddz = pz - fz;
      const d = ddx * ddx + ddz * ddz;
      if (d < best) best = d;
    }
  }
  const r = Math.sqrt(best);
  return r > 1 ? 1 : r;
}

/** Plain-data description of an fbm height field — serializable to the
 * worklet runtime, unlike a NoiseProvider instance.
 *
 * Every field past `ridged` is optional AND inert at its default: a spec that
 * omits them all samples bit-identically to the pre-levers implementation.
 * That is load-bearing — canonical mechanic verification hashes trajectories
 * over this field (apps/everygame_web/src/field/canonical-mechanic.ts), so a
 * drifting default silently invalidates every stored hash.
 *
 * The record is FLAT on purpose. It crosses the JSI host-object boundary into
 * the voxel worklet runtime and is materialized field by field there
 * (voxel-core.ts materializeConfig); a nested object would cost another
 * proxied read per sample in the hot loop. Hence terraceSteps/terraceRamp
 * rather than a `terrace: {...}` sub-object.
 */
export interface NoiseSpec {
  amplitude: number;
  scale: number;
  octaves: number;
  /** Ridged fbm: fold each octave around its midpoint — sharp mountain
   * crests and carved valleys instead of rolling hills. */
  ridged: boolean;
  /** WHICH landscape. Two seeds are unrelated fields, not the same field at
   * different heights — that is `amplitude`'s job. Default 0, which is the
   * one landscape that existed before seeding was possible, reproduced bit
   * for bit. */
  seed?: number;
  /** Base noise per octave. "value" is smooth and rolling, "voronoi" is
   * cellular and pockmarked. Default "value". */
  kind?: "value" | "voronoi";
  /** How fast each octave's amplitude falls off. Default 0.5. Lower is
   * smoother (the big shapes dominate), higher is noisier. */
  gain?: number;
  /** How fast each octave's frequency climbs. Default 2. */
  lacunarity?: number;
  /** Reshape exponent on the normalized height. 1 leaves the shape alone,
   * above 1 sinks the mid-range into broad valleys with isolated peaks,
   * below 1 lifts it into high plateaus cut by canyons. Default 1. */
  power?: number;
  /** Number of terraces to cut the height range into. Omit or 0 for none. */
  terraceSteps?: number;
  /** Fraction of each terrace spent climbing to the next, 0..1. Small values
   * give sheer steps, large values a staircase of ramps. Default 0.3. */
  terraceRamp?: number;
  /** Weathering. Damps the fine octaves wherever the coarse ones have already
   * made the ground steep, so cliffs go smooth and flats keep their detail.
   * Measured against true world slope (rise over run): detail is scaled by
   * 1/(1 + erosion * slope), so at `erosion` 4 ground with a 0.5 grade keeps
   * a third of its fine detail and flat ground keeps all of it. Useful range
   * is roughly 2..20. Default 0 (off). Costs a
   * derivative per octave; on "voronoi" that derivative is four extra
   * samples, so the pair is the expensive combination. */
  erosion?: number;
}

/** The shape levers that act on the NORMALIZED 0..1 height, after the octaves
 * are summed and before it is scaled to world units. Deliberately separate from
 * the fbm loop: it is dimension-agnostic, so the planar and spherical samplers
 * share exactly one implementation of what `power` and the terraces mean. A
 * second copy is how the two would drift. */
export function reshape(spec: NoiseSpec, t0: number): number {
  "worklet";
  let t = t0;

  const power = spec.power === undefined ? 1 : spec.power;
  if (power !== 1) t = Math.pow(t, power);

  const steps = spec.terraceSteps === undefined ? 0 : spec.terraceSteps;
  if (steps >= 1) {
    const ramp = spec.terraceRamp === undefined ? 0.3 : spec.terraceRamp;
    const s = t * steps;
    const k = Math.floor(s);
    const f = s - k; // 0..1 across this terrace
    let r = ramp <= 0 ? 1 : f / ramp;
    if (r > 1) r = 1; // past the ramp, the plateau holds flat
    t = (k + r * r * (3 - 2 * r)) / steps;
  }
  return t;
}

// NOTE: order matters in this file. The worklets Babel plugin rewrites each
// `export function` with a "worklet" directive into a `const` binding, so
// declaration hoisting does NOT apply — a worklet used above its definition
// throws "Cannot access 'x' before initialization" at runtime, and only under
// Metro. Plain node (the test venue) hoists normally and sees nothing wrong.
// Keep helpers above their callers.
/** Height at (x,z) for a spec, in world units, centered on 0. */
export function sampleNoiseHeight(spec: NoiseSpec, x: number, z: number): number {
  "worklet";
  // Materialize every knob as a plain local before the loop: `spec` may be a
  // proxied host object on the worklet runtime, where each property read is
  // orders of magnitude slower than a local (catalog #44).
  const octaves = spec.octaves;
  const ridged = spec.ridged;
  const gain = spec.gain === undefined ? 0.5 : spec.gain;
  const lacunarity = spec.lacunarity === undefined ? 2 : spec.lacunarity;
  const erosion = spec.erosion === undefined ? 0 : spec.erosion;
  const voronoi = spec.kind === "voronoi";
  const salt = spec.seed === undefined ? 0 : spec.seed;

  let h = 0;
  let amp = 1;
  let freq = spec.scale;
  let norm = 0;

  if (erosion > 0) {
    // Weathered fbm. `dx`/`dz` accumulate the derivative of the octaves already
    // summed; each new octave is damped by how steep the ground is under it.
    // The damping multiplies BOTH the sum and its normalizer, so the result
    // stays a weighted average in 0..1 — steep ground just weights toward the
    // coarse octaves, which is what reads as weathering.
    //
    // The damping signal is TRUE WORLD SLOPE (rise over run), not the raw
    // noise derivative. Raw derivative is meaningless as a dial: it scales
    // with `scale` and `amplitude`, so at our world frequencies (~0.008) it
    // sits near 1e-2 and any fixed `erosion` does nothing. Converting to
    // world slope makes `erosion` mean the same thing on every terrain — the
    // number a person picks keeps working when they change the size of the
    // mountains. h/norm is the normalized height and `norm` does not vary
    // with x, so d(h/norm)/dx is dx/norm; times the 2*amplitude that maps
    // 0..1 onto world units. (`norm` here is the running sum, so the weights
    // of later octaves are treated as locally constant — an approximation,
    // and a harmless one: this is a look dial, not a measurement.)
    const toWorld = 2 * spec.amplitude;
    let dx = 0;
    let dz = 0;
    for (let o = 0; o < octaves; o++) {
      const sx = x * freq;
      const sz = z * freq;
      let n: number;
      let dndx: number;
      let dndz: number;
      if (voronoi) {
        // Voronoi is piecewise — no analytic derivative. Central differences.
        const e = 0.01;
        n = voronoiNoise(sx, sz, salt);
        dndx = (voronoiNoise(sx + e, sz, salt) - voronoiNoise(sx - e, sz, salt)) / (2 * e);
        dndz = (voronoiNoise(sx, sz + e, salt) - voronoiNoise(sx, sz - e, salt)) / (2 * e);
      } else {
        // Analytic derivative of the bilinear-smoothstep value noise. The
        // interpolant expands to a + k0*u + k1*v + k2*u*v, which differentiates
        // in closed form — no extra hashing.
        const ix = Math.floor(sx);
        const iz = Math.floor(sz);
        const fx = sx - ix;
        const fz = sz - iz;
        const a = hash2(ix, iz, salt);
        const b = hash2(ix + 1, iz, salt);
        const c = hash2(ix, iz + 1, salt);
        const d = hash2(ix + 1, iz + 1, salt);
        const u = fx * fx * (3 - 2 * fx);
        const v = fz * fz * (3 - 2 * fz);
        const du = 6 * fx * (1 - fx);
        const dv = 6 * fz * (1 - fz);
        const k0 = b - a;
        const k1 = c - a;
        const k2 = a - b - c + d;
        n = a + k0 * u + k1 * v + k2 * u * v;
        dndx = (k0 + k2 * v) * du;
        dndz = (k1 + k2 * u) * dv;
      }
      if (ridged) {
        // r = 1 - |2n - 1|, then squared. Chain the derivative through both.
        const sign = 2 * n - 1 >= 0 ? 1 : -1;
        const r = 1 - Math.abs(2 * n - 1);
        const dsdn = -4 * r * sign;
        n = r * r;
        dndx *= dsdn;
        dndz *= dsdn;
      }
      // Linear in slope magnitude, not slope squared. Real terrain here runs
      // 0.1 to 0.5 rise-over-run; squaring pushes that whole band to ~0.01
      // and the dial stops responding. The sqrt is why erosion is opt-in.
      let damp = 1;
      if (norm > 0) {
        const gx = (toWorld * dx) / norm;
        const gz = (toWorld * dz) / norm;
        damp = 1 / (1 + erosion * Math.sqrt(gx * gx + gz * gz));
      }
      const w = amp * damp;
      h += n * w;
      norm += w;
      // Accumulate AFTER damping so the first octave is never damped by
      // itself — the slope that damps octave o is the slope of octaves < o.
      dx += dndx * freq * w;
      dz += dndz * freq * w;
      amp *= gain;
      freq *= lacunarity;
    }
  } else {
    for (let o = 0; o < octaves; o++) {
      let n = voronoi
        ? voronoiNoise(x * freq, z * freq, salt)
        : valueNoise(x * freq, z * freq, salt);
      if (ridged) {
        n = 1 - Math.abs(2 * n - 1);
        n *= n; // sharpen the crests
      }
      h += n * amp;
      norm += amp;
      amp *= gain;
      freq *= lacunarity;
    }
  }

  return (reshape(spec, h / norm) - 0.5) * 2 * spec.amplitude; // centered on 0, +/- amplitude
}

/** Height along a DIRECTION from a planet's centre — the spherical twin of
 * sampleNoiseHeight. Same octave structure, same reshape, same meaning for
 * every lever, sampled from 3D noise so the field wraps a sphere with no seam
 * and no pole pinch. (x,y,z) should be a unit vector; the caller scales it.
 *
 * NOT supported here: `erosion` and `kind: "voronoi"`. Erosion damps on an
 * analytic 2D slope derivative that has to be rederived on a curved surface,
 * and the voronoi lattice is planar. Both are IGNORED rather than approximated
 * — a lever that silently does something different in 3D would be worse than
 * one that is documented as absent. Callers should hide them on a sphere. */
export function sampleNoiseHeight3(spec: NoiseSpec, x: number, y: number, z: number): number {
  "worklet";
  const octaves = spec.octaves;
  const ridged = spec.ridged;
  const gain = spec.gain === undefined ? 0.5 : spec.gain;
  const lacunarity = spec.lacunarity === undefined ? 2 : spec.lacunarity;
  const salt = spec.seed === undefined ? 0 : spec.seed;

  let h = 0;
  let amp = 1;
  let freq = spec.scale;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    let n = noise3(x, y, z, freq, salt);
    if (ridged) {
      n = 1 - Math.abs(2 * n - 1);
      n *= n; // sharpen the crests
    }
    h += n * amp;
    norm += amp;
    amp *= gain;
    freq *= lacunarity;
  }
  return (reshape(spec, h / norm) - 0.5) * 2 * spec.amplitude;
}

// ── HeightProvider: the source of truth, decoupled from render + physics ──
// Swap the implementation (noise -> heightmap -> real-world DEM) without
// touching either consumer.
export interface HeightProvider {
  heightAt(x: number, z: number): number;
}

/** Every knob, all optional — the options form of the NoiseProvider
 * constructor. Anything omitted takes the default. */
export type NoiseOptions = Partial<NoiseSpec>;

export class NoiseProvider implements HeightProvider {
  /** The plain-data field description — what crosses to the worklet runtime. */
  readonly spec: NoiseSpec;
  /** Positional form (amplitude, scale, octaves, ridged) for the four
   * original knobs, or an options object for all of them. The positional
   * form stays because a pile of call sites and the template still use it. */
  constructor(options: NoiseOptions);
  constructor(amplitude?: number, scale?: number, octaves?: number, ridged?: boolean);
  constructor(
    amplitudeOrOptions: number | NoiseOptions = 6,
    scale = 0.015,
    octaves = 4,
    ridged = false,
  ) {
    if (typeof amplitudeOrOptions === "object") {
      const o = amplitudeOrOptions;
      this.spec = {
        amplitude: o.amplitude === undefined ? 6 : o.amplitude,
        scale: o.scale === undefined ? 0.015 : o.scale,
        octaves: o.octaves === undefined ? 4 : o.octaves,
        ridged: o.ridged === undefined ? false : o.ridged,
      };
      // Copy the optional levers only when set, so an unset lever stays
      // absent from the spec rather than present-and-undefined — the voxel
      // worklet materializes this record field by field.
      if (o.seed !== undefined) this.spec.seed = o.seed;
      if (o.kind !== undefined) this.spec.kind = o.kind;
      if (o.gain !== undefined) this.spec.gain = o.gain;
      if (o.lacunarity !== undefined) this.spec.lacunarity = o.lacunarity;
      if (o.power !== undefined) this.spec.power = o.power;
      if (o.terraceSteps !== undefined) this.spec.terraceSteps = o.terraceSteps;
      if (o.terraceRamp !== undefined) this.spec.terraceRamp = o.terraceRamp;
      if (o.erosion !== undefined) this.spec.erosion = o.erosion;
    } else {
      this.spec = { amplitude: amplitudeOrOptions, scale, octaves, ridged };
    }
  }
  heightAt(x: number, z: number): number {
    return sampleNoiseHeight(this.spec, x, z);
  }
}

// Height at the given quantile of the provider's field over a size² tile
// (0.35 ≈ "lakes fill the lowest third"). Water level, spawn heights, etc.
// should derive from this rather than assuming the field is centered on 0 —
// that holds for any provider, including real-world DEM later. Lives here
// (pure math, no three) so headless hosts can compute the SAME sea level the
// renderer uses.
export function quantileHeight(
  provider: HeightProvider,
  size: number,
  quantile: number,
  step = 4,
): number {
  const samples: number[] = [];
  for (let x = -size / 2; x <= size / 2; x += step) {
    for (let z = -size / 2; z <= size / 2; z += step) {
      samples.push(provider.heightAt(x, z));
    }
  }
  samples.sort((a, b) => a - b);
  const i = Math.min(samples.length - 1, Math.max(0, Math.floor(samples.length * quantile)));
  return samples[i];
}
