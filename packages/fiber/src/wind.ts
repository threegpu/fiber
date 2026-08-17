// Wind — the shared uniform bus and the one sway math every wind consumer uses.
//
// Three vendored reference apps (false-earth, jungle-trail, ashmaw-realm) each
// hand-rolled this exact system: a slow travelling gust front
// sin(time − dot(worldPos, windDir)) modulating per-vertex sway through a
// root-to-tip flex attribute, applied in WORLD space so instances stay in
// phase. Registered here once so nothing rebuilds it a fourth time. Technique
// credit: ashmaw-realm's wind.glsl.js + GlobalUniforms pattern (MIT),
// false-earth's TSL wind helpers (MIT) — reimplemented, not ported.
//
// The bus is the ashmaw GlobalUniforms pattern in TSL terms: ONE set of
// uniform node OBJECTS shared by identity. Every material whose node graph
// references bus.time sees the same write; one `tick(dt)` per frame reaches
// every subscribed material with zero per-material traffic.
//
// The math lives twice, deliberately in lockstep:
//   - plain-number functions (windDir/windGust/windSwayOffset) — deterministic,
//     dependency-free, pinned by a fixture test in the app check suite;
//   - TSL node builders (windGustNode/windSwaySample) — the SAME expressions,
//     built from the bus uniforms for the vertex stage.
// Edit one, edit the other; the fixture test pins the reference behavior.
// This is render-layer math (layer: "render" — never hashed, never simulated),
// so plain Math.sin is correct here; detmath is for sim paths.

import { uniform, sin, vec3, float, mix, clamp, positionLocal, positionWorld, attribute } from "three/tsl";
import type * as THREE from "three/webgpu";

/** Inert wind parameters, exactly the registered `Wind` primitive's params. */
export interface WindConfig {
  /** Direction the wind blows TOWARD, in compass-style degrees on the ground
   * plane: 0 blows toward +X, 90 toward +Z. */
  heading: number;
  /** Peak sway in meters at full flex (0 = still air — the inert default). */
  strength: number;
  /** How much of the wind arrives in gusts vs a steady push, 0..1. */
  gustiness: number;
  /** Gust-front travel speed multiplier (1 = 8 m/s downwind). */
  speed: number;
}

export const WIND_DEFAULTS: WindConfig = { heading: 0, strength: 0, gustiness: 0.5, speed: 1 };

/** Gust fronts are this many meters apart... */
const GUST_WAVELENGTH_M = 40;
/** ...and travel downwind at this many m/s when cfg.speed is 1. */
const GUST_SPEED_MS = 8;
const GUST_FREQ = (2 * Math.PI) / GUST_WAVELENGTH_M;

/** Unit ground-plane direction the wind blows toward: heading 0 → +X, 90 → +Z. */
export function windDir(heading: number): [number, number] {
  const rad = (heading * Math.PI) / 180;
  return [Math.cos(rad), Math.sin(rad)];
}

/**
 * The travelling gust front, evaluated at one world point. Returns the sway
 * modulation in [1 - gustiness, 1]: a fully steady wind (gustiness 0) is a
 * constant 1; a fully gusty wind (gustiness 1) breathes between 0 and 1 as
 * fronts pass. Phase is world-anchored, so neighbours sway together.
 */
export function windGust(time: number, worldX: number, worldZ: number, cfg: WindConfig): number {
  const [dx, dz] = windDir(cfg.heading);
  const phase = (time * cfg.speed * GUST_SPEED_MS - (worldX * dx + worldZ * dz)) * GUST_FREQ;
  const front = 0.5 + 0.5 * Math.sin(phase);
  return 1 - cfg.gustiness + cfg.gustiness * front;
}

/**
 * Where the wind puts a vertex: the ground-plane displacement for a point at
 * `worldX/worldZ` with root-to-tip flex `flex` (0 at the root, 1 at the tip).
 * At flex 1 and a gust peak the tip moves exactly `strength` meters downwind.
 */
export function windSwayOffset(
  time: number,
  worldX: number,
  worldZ: number,
  flex: number,
  cfg: WindConfig,
): [number, number] {
  const [dx, dz] = windDir(cfg.heading);
  const sway = cfg.strength * flex * windGust(time, worldX, worldZ, cfg);
  return [dx * sway, dz * sway];
}

// three's generic TSL node types are unstable across releases (text.tsx fights
// the same battle) — pin the uniform type by inference instead of by name.
const numberUniform = (value: number) => uniform(value);
type Uniform = ReturnType<typeof numberUniform>;

export interface WindBus {
  /** Seconds of accumulated wind time. Advance with tick(); never write directly. */
  time: Uniform;
  dirX: Uniform;
  dirZ: Uniform;
  strength: Uniform;
  gustiness: Uniform;
  speed: Uniform;
  /** Write the doc's inert params once (heading materializes into dirX/dirZ). */
  set(cfg: WindConfig): void;
  /** One write per frame; every subscribed material sees it by identity. */
  tick(dt: number): void;
}

/** Make a wind bus: the shared uniform objects every consumer subscribes to. */
export function createWindBus(cfg: WindConfig = WIND_DEFAULTS): WindBus {
  const bus: WindBus = {
    time: uniform(0),
    dirX: uniform(1),
    dirZ: uniform(0),
    strength: uniform(0),
    gustiness: uniform(0),
    speed: uniform(1),
    set(next: WindConfig) {
      const [dx, dz] = windDir(next.heading);
      bus.dirX.value = dx;
      bus.dirZ.value = dz;
      bus.strength.value = next.strength;
      bus.gustiness.value = next.gustiness;
      bus.speed.value = next.speed;
    },
    tick(dt: number) {
      bus.time.value += dt;
    },
  };
  bus.set(cfg);
  return bus;
}

/** The TSL node type at this module's call boundary. */
export type WindNode = THREE.Node;

// The operable slice of a TSL node this module relies on. three's full node
// generics collapse to `never` under strict tsc (the text.tsx battle), so the
// public boundary stays THREE.Node and the arithmetic goes through this slice.
interface Chain {
  mul(v: number | Chain): Chain;
  add(v: number | Chain): Chain;
  sub(v: number | Chain): Chain;
  div(v: number | Chain): Chain;
  max(v: number | Chain): Chain;
  readonly x: Chain;
  readonly z: Chain;
}
const chain = (node: unknown): Chain => node as Chain;

/** TSL mirror of windGust(): the gust modulation at `worldPos` (a vec3 node,
 * usually positionWorld or an instance root position). */
export function windGustNode(bus: WindBus, worldPos: WindNode): WindNode {
  const p = chain(worldPos);
  const along = p.x.mul(chain(bus.dirX)).add(p.z.mul(chain(bus.dirZ)));
  const phase = chain(bus.time).mul(chain(bus.speed)).mul(GUST_SPEED_MS).sub(along).mul(GUST_FREQ);
  const front = chain(sin(phase as never)).mul(0.5).add(0.5);
  return chain(float(1)).sub(chain(bus.gustiness)).add(chain(bus.gustiness).mul(front)) as unknown as WindNode;
}

/** TSL mirror of windSwayOffset(): the vertex-stage displacement (a vec3 with
 * y = 0) for a vertex whose root-to-tip flex is `flex` (an attribute node,
 * 0 at the root, 1 at the tip). Add it to the vertex position in WORLD space
 * so every instance sways in phase with its neighbours. */
export function windSwayNode(bus: WindBus, worldPos: WindNode, flex: WindNode): WindNode {
  const sway = chain(bus.strength).mul(chain(flex)).mul(chain(windGustNode(bus, worldPos)));
  return vec3(chain(bus.dirX).mul(sway) as never, 0, chain(bus.dirZ).mul(sway) as never) as unknown as WindNode;
}

/**
 * The foliage vertex: positionLocal displaced by windSwayNode, with flex read
 * from the geometry's baked `aFlex` attribute (0 root, 1 tip) scaled by
 * `windResponse`. Assign to material.positionNode on scatter species.
 *
 * Instancing note: three's WebGPU instance node applies instanceMatrix to
 * positionLocal BEFORE material positionNode runs, and <Scatter> mounts its
 * InstancedMesh at identity — so "local" here already IS world space, and the
 * whole field leans downwind coherently. Verified in the lab (V4); if a future
 * consumer puts a rotated transform on the mesh itself, the lean rotates with
 * it — keep scatter meshes at identity.
 */
export function windFoliagePositionNode(
  bus: WindBus,
  windResponse = 1,
): NonNullable<THREE.MeshStandardNodeMaterial["positionNode"]> {
  const flex = chain(attribute("aFlex", "float")).mul(windResponse);
  const sway = windSwayNode(bus, positionWorld as unknown as WindNode, flex as unknown as WindNode);
  return chain(positionLocal).add(chain(sway)) as unknown as NonNullable<
    THREE.MeshStandardNodeMaterial["positionNode"]
  >;
}

export interface WindWaterNodes {
  /** Assign to material.positionNode on a ground plane authored XY and rotated
   * -π/2 about X (local +Z is world +Y — the standard sea-plane mount). */
  positionNode: NonNullable<THREE.MeshStandardNodeMaterial["positionNode"]>;
  /** Assign to material.colorNode: the base color lifted toward the crest
   * color at wave tops, so the swell reads from above without normal math. */
  colorNode: NonNullable<THREE.MeshStandardNodeMaterial["colorNode"]>;
}

/** Water surface swell riding the bus: a primary travelling wave downwind at
 * the gust front's own pace plus a slower crossing swell, so the sea never
 * reads as a scrolling texture. Peak displacement is 0.15 × strength meters.
 * Colors are [r, g, b] in 0..1. Still air (strength 0) is a flat, base-colored
 * plane — but prefer not mounting this at all when the doc has no wind. */
export function windWaterNodes(
  bus: WindBus,
  baseColor: [number, number, number],
  crestColor: [number, number, number],
): WindWaterNodes {
  const TWO_PI = Math.PI * 2;
  const p = chain(positionWorld);
  const along = p.x.mul(chain(bus.dirX)).add(p.z.mul(chain(bus.dirZ)));
  const across = p.z.mul(chain(bus.dirX)).sub(p.x.mul(chain(bus.dirZ)));
  const h1 = chain(sin(chain(bus.time).mul(chain(bus.speed)).mul(GUST_SPEED_MS).sub(along).mul(TWO_PI / 60) as never));
  const h2 = chain(sin(chain(bus.time).mul(chain(bus.speed)).mul(GUST_SPEED_MS * 0.6).sub(across).mul(TWO_PI / 37) as never));
  const height = chain(bus.strength).mul(h1.mul(0.1).add(h2.mul(0.05)));
  const crest = chain(clamp(height.div(chain(bus.strength).mul(0.15).max(1e-5)).mul(0.5).add(0.5) as never, 0, 1));
  return {
    positionNode: chain(positionLocal).add(vec3(0, 0, height as never) as never) as unknown as WindWaterNodes["positionNode"],
    colorNode: mix(vec3(...baseColor), vec3(...crestColor), crest as never) as unknown as WindWaterNodes["colorNode"],
  };
}
