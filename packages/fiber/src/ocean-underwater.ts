// Underwater view: Snell's window + total internal reflection.
// When the camera is below the water surface (NdotV < 0), the fragment
// shows either the sky refracted through the surface (Snell's window)
// or scattered underwater light (total internal reflection at steep angles).
// Ported from vendor/abyssal-ocean (MIT, squall01337).
//
// Not yet ported (requires Effects system integration):
// - Height probe: GPU readback of displaced height at camera XZ
// - Volumetric fog: depth-based exponential fog with underwater tint

import {
  Fn,
  float,
  vec3,
  normalize,
  refract,
  dot,
  mix,
  step,
} from "three/tsl";

// Returns the underwater color for a fragment viewed from below the surface.
// Call this in the ocean material's colorNode when dot(N, V) < 0.
export function underwaterColor(
  N: any,
  V: any,
  skyColorFn: (dir: any) => any,
  scatterColor: any,
  foamShaded: any,
  foamCoverage: any,
) {
  return Fn(() => {
    const Nb = N.negate();
    const rr = refract(V.negate(), Nb, float(1.333));

    const notTIR = step(float(1e-6), dot(rr, rr));
    const tirCol = scatterColor.mul(0.85);
    const refractedCol = skyColorFn(normalize(rr.add(vec3(0, 1e-6, 0))))
      .mul(0.92)
      .add(scatterColor.mul(0.1));

    const base = mix(tirCol, refractedCol, notTIR);
    return mix(base, foamShaded.mul(0.8), foamCoverage.mul(0.6));
  })();
}
