// Bark — ONE TSL material for every branch tube in the foliage kit.
//
// Built from three's OWN nodes only: `uv`, `normalMap` (which goes through
// TBNViewMatrix), `materialColor`/`materialRoughness`, and `positionLocal` via
// windFoliagePositionNode. Nothing here reconstructs an instance matrix or reads
// an instanced attribute, so one material draws a single <mesh> specimen
// (/plant) and Scatter's InstancedMesh forest (/scatter, /world) alike — see
// memory canopybias-breaks-instanced-scatter for what happens otherwise.
//
// The surface is a three-octave value-noise FBM (Gaia's hash from
// grass-shading, MIT) in the M1-07 bark UV: u is the angle fraction around the
// limb, v is METRES from the root. The noise is PERIODIC in u — each octave's
// lattice wraps modulo an integer period — so the doubled seam vertex at u = 0
// and u = 1 samples one value and the seam is invisible. v is never wrapped: a
// texture metre is a world metre on a trunk and on a twig alike, and
// simpleTree's trunk bakes the same metric v. More cells around than along is
// what reads as vertical fissures. Simple noise, deliberately not furrow-guided
// bark (out of M1 scope).
//
// Normals: three's `normalMap` node expects a [0,1]-packed tangent-space normal
// and multiplies it by TBNViewMatrix. With a `tangent` attribute (branchingPlant)
// that frame is the baked one; without (simpleTree) three 0.185 derives it from
// screen-space derivatives — both correct, neither needs anything from us. The
// gradient here is a forward difference of the height field, x along +u
// (tangent), y along +v (bitangent = normal × tangent, w = +1, which the
// geometry test pins as pointing UP the limb).

import type * as THREE from "three";
import { MeshStandardNodeMaterial, type Node } from "three/webgpu";
import {
  float,
  Fn,
  materialColor,
  materialRoughness,
  mix,
  mod,
  normalMap,
  uv,
  vec2,
  vec3,
} from "three/tsl";
import { bladeHash21 } from "./grass-shading";
import { WIND_RESPONSE_KEY } from "./scatter";
import { windFoliagePositionNode, type WindBus } from "./wind";

export interface BarkMaterialOptions {
  /** Base bark colour; the fissure pattern darkens and lightens around it. */
  color?: THREE.ColorRepresentation;
  /** Mean roughness; cracks are rougher, plates smoother. Default 0.9. */
  roughness?: number;
  /** Lightness swing of the pattern, 0 = flat colour. Default 0.6. */
  contrast?: number;
  /** Normal perturbation strength, 0 = no bump. Default 1. */
  bump?: number;
  /** Noise cells per metre ALONG the limb. Default 2 (a feature every ~0.5 m). */
  grain?: number;
  /** Subscribe to a wind bus: vertices sway by the baked `aFlex` attribute. */
  wind?: WindBus;
  /** How hard this material answers the wind, 0..1 scale on flex. Default 1. */
  windResponse?: number;
}

/**
 * Cells AROUND the limb per octave. Each is the octave's u frequency AND its
 * wrap period, so the pattern is seamless by construction — and each must be an
 * integer, which the unit test pins: a fractional period puts a visible seam
 * down every trunk.
 */
export const BARK_U_PERIODS = [6, 12, 24] as const;
const OCTAVE_AMPLITUDES = [0.5, 0.25, 0.125] as const;
const AMPLITUDE_SUM = 0.875;
/** v-offset per octave so the octaves do not share lattice corners. */
const OCTAVE_V_OFFSETS = [0, 17.3, 41.9] as const;
/** Forward-difference steps: half the finest cell in each direction. */
const STEP_U = 1 / (2 * BARK_U_PERIODS[2]);
// The u term dominates: sharp variation AROUND the limb carved into a round
// trunk is what raking light reads as vertical fissures. Bright sky IBL washes
// out flat albedo, so the relief carries the look, not the colour swing.
const BUMP_U = 0.18;
const BUMP_V = 0.08;

/** Value noise whose lattice wraps in x every `period` cells: x = 0 and
 * x = period sample the same corner. Reuses grass-shading's hash. */
const periodicNoise = Fn(([point, period]: [Node<"vec2">, Node<"float">]) => {
  const cell = point.floor();
  const f = point.fract();
  const eased = f.mul(f).mul(f.mul(-2).add(3));
  const x0 = mod(cell.x, period);
  const x1 = mod(cell.x.add(1), period);
  const a = bladeHash21(vec2(x0, cell.y));
  const b = bladeHash21(vec2(x1, cell.y));
  const c = bladeHash21(vec2(x0, cell.y.add(1)));
  const d = bladeHash21(vec2(x1, cell.y.add(1)));
  return mix(mix(a, b, eased.x), mix(c, d, eased.x), eased.y);
});

/** The bark height field in [0, 1] at (u around, v metres). */
const barkHeight = Fn(([u, v, grain]: [Node<"float">, Node<"float">, Node<"float">]) => {
  let sum: Node<"float"> | null = null;
  for (let i = 0; i < BARK_U_PERIODS.length; i++) {
    const period = BARK_U_PERIODS[i];
    const p = vec2(
      u.mul(period),
      v.mul(grain).mul(1 << i).add(OCTAVE_V_OFFSETS[i]),
    );
    const octave = periodicNoise(p, float(period)).mul(OCTAVE_AMPLITUDES[i]) as Node<"float">;
    sum = sum ? (sum.add(octave) as Node<"float">) : octave;
  }
  return sum!.div(AMPLITUDE_SUM);
});

/**
 * The bark material: colour, roughness and normal all driven by one seamless
 * height field on the branch UV. Pass as group 0 of a simpleTree /
 * branchingPlant material array. `color` and `roughness` stay live on the
 * material (they are read through materialColor / materialRoughness).
 */
export function barkMaterial({
  color = "#5d4037",
  roughness = 0.9,
  contrast = 0.6,
  bump = 1,
  grain = 2,
  wind,
  windResponse = 1,
}: BarkMaterialOptions = {}): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial({ color, roughness, metalness: 0 });

  const st = uv();
  const u = st.x as Node<"float">;
  const v = st.y as Node<"float">;
  const grainNode = float(grain);
  const stepV = 1 / (2 * grain * (1 << (BARK_U_PERIODS.length - 1)));
  const h = barkHeight(u, v, grainNode).toVar();

  // Cracks (low h) darker and rougher, plates lighter and a little smoother.
  const swing = h.sub(0.5);
  material.colorNode = materialColor.mul(swing.mul(contrast).add(1));
  material.roughnessNode = materialRoughness.sub(swing.mul(0.2)).clamp(0, 1);

  if (bump > 0) {
    const hu = barkHeight(u.add(STEP_U), v, grainNode);
    const hv = barkHeight(u, v.add(stepV), grainNode);
    const slopeU = hu.sub(h).div(STEP_U);
    const slopeV = hv.sub(h).div(stepV);
    const tangentNormal = vec3(
      slopeU.mul(-BUMP_U * bump),
      slopeV.mul(-BUMP_V * bump),
      1,
    ).normalize();
    material.normalNode = normalMap(tangentNormal.mul(0.5).add(0.5));
  }

  if (wind) {
    // ONE local read twice — the seam publishes exactly what the graph got.
    const response = windResponse;
    material.positionNode = windFoliagePositionNode(wind, response);
    material.userData[WIND_RESPONSE_KEY] = response;
  } else {
    material.userData[WIND_RESPONSE_KEY] = 0;
  }
  return material;
}
