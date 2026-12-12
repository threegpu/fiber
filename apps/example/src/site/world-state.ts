/** Browser-local artwork. Every pose is sampled directly; elapsed frames are never replayed. */
export const HOUR = 3600;
export const DAY = 24 * HOUR;
export const RADIUS = 40;
export type V3 = [number, number, number];
export function updateWorldProjection(camera: { near: number; far: number; updateProjectionMatrix(): void }, distance: number) {
  const near = Math.max(0.0000005, Math.min(0.1, distance * 0.01));
  const far = Math.max(800, distance * 8);
  if (camera.near !== near || camera.far !== far) {
    camera.near = near;
    camera.far = far;
    camera.updateProjectionMatrix();
  }
}
export const clamp = (x: number) => Math.max(0, Math.min(1, x));
export const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
export function noise(seed: number, index: number) {
  let x = (seed ^ Math.imul(index + 1, 0x45d9f3b)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}
/** Blend adjacent seeded states, with zero slope at their shared endpoints. */
export function climate(seed: number, age: number, period: number) {
  const n = Math.floor(age / period);
  const t = smooth(0, 1, (age % period) / period);
  return noise(seed, n) * (1 - t) + noise(seed, n + 1) * t;
}

type StorageLike = Pick<Storage, "getItem" | "setItem">;
type ClockInput = { now: () => number; storage: () => StorageLike; entropy: () => number };
export function createWorldClock({ now, storage, entropy }: ClockInput) {
  const initial = now();
  const fallback = { seed: entropy() >>> 0, firstVisit: Number.isFinite(initial) ? initial : 0 };
  let visit = fallback;
  try {
    const store = storage();
    const saved = JSON.parse(store.getItem("threegpu.world.v1") ?? "null");
    if (saved && Number.isInteger(saved.seed) && saved.seed >= 0 && saved.seed <= 0xffffffff &&
        typeof saved.firstVisit === "number" && Number.isFinite(saved.firstVisit) && saved.firstVisit >= 0) visit = saved;
    else store.setItem("threegpu.world.v1", JSON.stringify(visit));
  } catch { /* Private mode and blocked storage keep the same in-memory visit. */ }
  return { ...visit, age: () => {
    const age = (now() - visit.firstVisit) / 1000;
    return Number.isFinite(age) ? Math.max(0, age) : 0;
  } };
}

/** The harness injects a wall clock before import, only on a local test host. No UI or URL control. */
export function browserWorldClock() {
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  const injected = local ? (window as Window & { __THREEGPU_WORLD_CLOCK__?: () => number }).__THREEGPU_WORLD_CLOCK__ : undefined;
  return createWorldClock({
    now: injected ?? Date.now,
    storage: () => localStorage,
    entropy: () => crypto.getRandomValues(new Uint32Array(1))[0],
  });
}

/** Two long rocky arms surround a drowned central valley. Same field for globe and close patches. */
export function terrainHeight(seed: number, x: number, z: number) {
  const phase = noise(seed, 7) * 2;
  const left = Math.exp(-(((x + 3.4 + z * 0.19) / 1.8) ** 2) - ((z + 0.8) / 8) ** 2) * 2.6;
  const right = Math.exp(-(((x - 3.5 - z * 0.12) / 2.1) ** 2) - ((z + 1.8) / 7) ** 2) * 3.1;
  const mainland = smooth(-4, -13, z) * 2;
  const rock = (Math.sin(x * 2.4 + phase) * Math.cos(z * 1.7) * 0.07 + Math.sin(x * 8 + z * 3) * 0.025);
  const poolDistance = ((x - 0.7) ** 2 + (z + 3) ** 2);
  const poolRim = 0.16 * Math.exp(-poolDistance / 0.42) - 0.43 * Math.exp(-poolDistance / 0.09);
  return -0.65 + left + right + mainland + rock + poolRim;
}
export function surfacePoint(seed: number, x: number, z: number): V3 {
  const y = Math.sqrt(Math.max(0, RADIUS * RADIUS - x * x - z * z));
  return [x, y + terrainHeight(seed, x, z), z];
}
// The sand grain sits in the central pool, beneath the same split headland.
export const POOL: V3 = [0.7, 0, -3];
export function poolPoint(seed: number): V3 { return surfacePoint(seed, POOL[0], POOL[2]); }

/** Local height of the same radially displaced sphere used by the water shader. */
export function waterHeight(x: number, z: number, tide: number, motion: number, waves = true) {
  let radius = RADIUS + tide;
  // Three fixed-point steps resolve the shader's base-sphere x/z coordinates.
  for (let i = 0; i < 3; i++) {
    const wave = waves ? Math.sin(x / radius * RADIUS * 13 + motion * 0.06) * Math.sin(z / radius * RADIUS * 19 - motion * 0.08) * 0.006 : 0;
    radius = RADIUS + tide + wave;
  }
  return Math.sqrt(Math.max(0, radius * radius - x * x - z * z));
}

type Key = { at: number; position: V3; target: V3; micro: number };
function keys(seed: number): Key[] {
  const p = poolPoint(seed);
  // Clear the rim before descending almost vertically into the pool.
  const rim: V3 = [0.72, Math.max(surfacePoint(seed, 0.72, -2.5)[1], waterHeight(0.72, -2.5, 0, 0) + 0.041) + 0.4, -2.5];
  const abovePool: V3 = [p[0] + 0.003, waterHeight(p[0] + 0.003, p[2] + 0.005, 0, 0) + 0.3, p[2] + 0.005];
  const diveTop: V3 = [abovePool[0], waterHeight(abovePool[0], abovePool[2], 0, 0, false) + 0.08, abovePool[2]];
  const diveBottom: V3 = [abovePool[0], waterHeight(abovePool[0], abovePool[2], 0, 0, false) - 0.044, abovePool[2]];
  return [
    { at: 0, position: [145, 105, 160], target: [22, 15, 0], micro: 0 },
    { at: 3 * HOUR, position: [68, 100, 100], target: [0, 20, 0], micro: 0 },
    { at: 10 * HOUR, position: [3, 44.8, 18], target: [0, 40.3, -8], micro: 0 },
    { at: 48 * HOUR, position: [0, 44.2, 10], target: [0, 40, -6], micro: 0 },
    { at: 72 * HOUR, position: [0, 40.65, 3], target: [0.3, 40.1, -7], micro: 0 },
    { at: 7 * DAY, position: rim, target: p, micro: 0 },
    { at: 8.5 * DAY, position: abovePool, target: p, micro: 0 },
    // Cross in one smooth minute; the camera outruns the rendered waves.
    { at: 9.5 * DAY - 30, position: diveTop, target: p, micro: 0 },
    { at: 9.5 * DAY + 30, position: diveBottom, target: p, micro: 0 },
    { at: 12 * DAY, position: [p[0] + 0.003, p[1] + 0.003, p[2] + 0.005], target: p, micro: 0 },
    { at: 14 * DAY, position: [p[0] + 0.00012, p[1] + 0.00016, p[2] + 0.0005], target: [p[0] - 0.00012, p[1] + 0.00008, p[2] - 0.00006], micro: 1 },
    { at: 18 * DAY, position: [p[0] - 0.0002, p[1] + 0.00017, p[2] + 0.00048], target: [p[0] - 0.00012, p[1] + 0.00008, p[2] - 0.00006], micro: 1 },
    { at: 20.5 * DAY - 30, position: diveBottom, target: p, micro: 0 },
    { at: 20.5 * DAY + 30, position: diveTop, target: p, micro: 0 },
    { at: 21.5 * DAY, position: abovePool, target: p, micro: 0 },
    { at: 22 * DAY, position: rim, target: p, micro: 0 },
    { at: 26 * DAY, position: [0, 50, 18], target: [0, 40, -4], micro: 0 },
    { at: 30 * DAY, position: [68, 100, 100], target: [0, 20, 0], micro: 0 },
  ];
}
const mixV = (a: V3, b: V3, t: number): V3 => a.map((v, i) => v * (1 - t) + b[i] * t) as V3;
export function evaluateWorld(seed: number, elapsed: number) {
  const age = Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0;
  const routeAge = age < 30 * DAY ? age : 3 * HOUR + ((age - 30 * DAY) % (30 * DAY - 3 * HOUR));
  const path = keys(seed);
  let i = 1;
  while (i < path.length - 1 && routeAge > path[i].at) i++;
  const a = path[i - 1], b = path[i];
  const t = smooth(a.at, b.at, routeAge);
  // A logarithmic approach retains visible movement over six orders of magnitude.
  const target = mixV(a.target, b.target, t);
  const av = a.position.map((v, k) => v - a.target[k]) as V3;
  const bv = b.position.map((v, k) => v - b.target[k]) as V3;
  const al = Math.hypot(...av), bl = Math.hypot(...bv);
  const distance = Math.exp(Math.log(al) * (1 - t) + Math.log(bl) * t);
  const direction = mixV(av.map(v => v / al) as V3, bv.map(v => v / bl) as V3, t);
  const norm = Math.hypot(...direction);
  const camera = t === 0 ? [...a.position] as V3 : t === 1 ? [...b.position] as V3 : direction.map((v, k) => target[k] + v / norm * distance) as V3;
  const tide = Math.sin((age / (12.42 * HOUR)) * Math.PI * 2) * 0.035;
  const motion = age % (Math.PI * 2000);
  // Follow the tide through a broad band. The one-minute dive/ascent
  // crosses the faster waves once each way, including the actual mesh facets.
  const meanWater = waterHeight(camera[0], camera[2], 0, 0, false);
  // Anchor the bottom of this band below the lowest possible tide + wave.
  // Motion compresses the water column without moving the microscopic bed.
  const follow = clamp((camera[1] - meanWater + 0.044) / 0.044) * smooth(7 * DAY, 8.5 * DAY, routeAge) * (1 - smooth(21.5 * DAY, 22 * DAY, routeAge));
  camera[1] += (waterHeight(camera[0], camera[2], tide, motion, false) - meanWater) * follow;
  const waterDepth = waterHeight(camera[0], camera[2], tide, motion) - camera[1];
  const underwater = smooth(-0.025, 0.025, waterDepth);
  return {
    seed, age, routeAge, camera, target, distance: Math.hypot(...camera.map((v, k) => v - target[k])),
    atmosphere: 1 - smooth(4, 55, Math.hypot(...camera) - RADIUS),
    ignition: smooth(HOUR, HOUR + 120, age),
    planets: smooth(2 * HOUR, 3 * HOUR, age),
    growth: smooth(30 * HOUR, 60 * HOUR, age),
    micro: a.micro * (1 - t) + b.micro * t,
    tide, waterDepth, underwater,
    sun: ((age - 10 * HOUR) / (26 * HOUR)) * Math.PI * 2,
    weather: climate(seed + 13, age, 2 * DAY),
    season: climate(seed + 29, age, 30 * DAY),
    route: climate(seed + 43, age, 3 * DAY),
    // Reduce huge shader time without a visible seam: all oscillations use integer harmonics.
    motion,
  };
}
export type WorldState = ReturnType<typeof evaluateWorld>;
export function flockVisible(state: WorldState) {
  return state.age >= 72 * HOUR && state.routeAge >= 72 * HOUR && state.routeAge < 9 * DAY;
}

/** The visible star and the scene light use one direction through the approach. */
export function worldLight(state: WorldState): V3 {
  const f = state.target.map((v, i) => v - state.camera[i]) as V3;
  const fl = Math.hypot(...f); for (let i = 0; i < 3; i++) f[i] /= fl;
  const r: V3 = [-f[2], 0, f[0]];
  const rl = Math.hypot(...r); for (let i = 0; i < 3; i++) r[i] /= rl;
  const up: V3 = [-r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1]];
  const approach = f.map((v, i) => v + up[i] * 0.3 - r[i] * 0.05) as V3;
  const base: V3 = [Math.cos(state.sun) * 0.8, Math.max(0.15, 0.22 + Math.sin(state.sun) * 0.65), 0.45];
  const blend = smooth(10 * HOUR, 60 * HOUR, state.routeAge) * (1 - smooth(26 * DAY, 30 * DAY, state.routeAge));
  return mixV(approach, base, blend);
}

/** Analytic flight. The shadows use this exact pose and the scene's light direction. */
export function flockPose(seed: number, age: number, i: number, state = evaluateWorld(seed, age)) {
  const light = worldLight(state);
  const phase = (age - 72 * HOUR) * Math.PI * 2 / 240;
  // Start with a water hit in the central channel, then walk back along the
  // current light ray. The projected flock therefore leads its real birds.
  const hitX = (i % 3 - 1) * 0.12 + (1 - Math.cos(phase)) * 0.06 + (noise(seed, i + 11) - 0.5) * 0.02;
  const hitZ = -0.25 - Math.floor(i / 3) * 0.4 - Math.sin(phase) * 7.64 + (climate(seed + i, age, 3 * DAY) - 0.5) * 0.1;
  const hitY = Math.sqrt((RADIUS + state.tide) ** 2 - hitX * hitX - hitZ * hitZ);
  const height = 2.4 + Math.floor(i / 3) * 0.1 + Math.sin(age * 0.8 + i) * 0.08;
  const alongRay = Math.min(4.2, height / Math.max(0.15, light[1]));
  const x = hitX + light[0] * alongRay;
  const z = hitZ + light[2] * alongRay;
  const water = Math.sqrt((RADIUS + state.tide) ** 2 - x * x - z * z);
  // Leave room for the wings when shallow light sends the flight toward a slope.
  const flightFloor = Math.max(surfacePoint(seed, x, z)[1], water) + 0.8;
  return {
    x,
    y: Math.max(hitY + light[1] * alongRay, flightFloor),
    z,
    heading: Math.atan2(-0.06 * Math.sin(phase), 7.64 * Math.cos(phase)),
    flap: Math.sin(age * 3.2 + i * 1.3) * 0.5,
  };
}

/** Ray/sphere projection plus its tangent-plane derivative, shared by both articulated wings. */
export function projectFlockShadow(pose: { x: number; y: number; z: number }, light: V3, tide: number) {
  const length = Math.hypot(...light);
  const d = light.map(v => -v / length) as V3;
  const p: V3 = [pose.x, pose.y, pose.z];
  const b = p.reduce((sum, v, i) => sum + v * d[i], 0);
  const c = p.reduce((sum, v) => sum + v * v, 0) - (RADIUS + tide) ** 2;
  const discriminant = b * b - c;
  if (discriminant < 0) return null;
  const t = -b - Math.sqrt(discriminant);
  if (t < 0) return null;
  const center = p.map((v, i) => v + d[i] * t) as V3;
  const normal = center.map(v => v / (RADIUS + tide)) as V3;
  const dot = normal.reduce((sum, v, i) => sum + v * d[i], 0);
  if (Math.abs(dot) < 0.0001) return null;
  const matrix = Array.from({ length: 9 }, (_, k) => {
    const row = Math.floor(k / 3), column = k % 3;
    return (row === column ? 1 : 0) - d[row] * normal[column] / dot;
  });
  return { center, normal, matrix };
}

/** sRGB sunlight, blended across the low-sun transition. */
export function worldSunColor(lightY: number): V3 {
  return mixV([230 / 255, 172 / 255, 130 / 255], [208 / 255, 229 / 255, 237 / 255], smooth(0.3, 0.5, lightY));
}
