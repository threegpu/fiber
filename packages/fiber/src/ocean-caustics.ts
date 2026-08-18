// Ocean caustics: inverse Jacobian of refracted-ray mapping through the FFT
// surface. Produces a TSL intensity node that terrain (or any surface below
// water) can compose into its fragment shader.
// Ported from vendor/abyssal-ocean (MIT, squall01337).

import { Fn, float, vec2, max, min, abs, exp, pow, smoothstep, texture } from "three/tsl";
import type { CascadeOutput } from "./ocean-fft";

// Sample combined slope (dDy/dx, dDy/dz) from all cascades at a world XZ position.
function slopeAtNode(cascadeOutputs: CascadeOutput[]) {
  return Fn(([p]: [any]) => {
    const slope = vec2(0).toVar();
    for (const c of cascadeOutputs) {
      slope.addAssign(texture(c.derivatives, p.div(c.lengthScale)).xy);
    }
    return slope;
  });
}

// Caustic intensity at a world position below the water surface.
// Projects the position up to the surface along the sun direction,
// samples slope derivatives with finite differences, and computes the
// 2x2 Jacobian of the refracted-ray mapping. Intensity = 1/|J|.
export function causticNode(
  cascadeOutputs: CascadeOutput[],
  sunDir: any,
) {
  const slopeAt = slopeAtNode(cascadeOutputs);

  return Fn(([worldPos]: [any]) => {
    const depth = max(worldPos.y.negate(), 0);
    const p = worldPos.xz.add(sunDir.xz.div(max(sunDir.y, float(0.18))).mul(depth));

    const e = float(0.4);
    const s0 = slopeAt(p);
    const sx = slopeAt(p.add(vec2(e, 0)));
    const sz = slopeAt(p.add(vec2(0, e)));

    const axx = sx.x.sub(s0.x).div(e);
    const azz = sz.y.sub(s0.y).div(e);
    const axz = sz.x.sub(s0.x).div(e);
    const azx = sx.y.sub(s0.y).div(e);

    const d = min(depth, float(26)).mul(0.25);
    const J = float(1).add(d.mul(axx)).mul(float(1).add(d.mul(azz))).sub(d.mul(d).mul(axz).mul(azx));
    const raw = float(1).div(max(abs(J), float(0.05)));

    const shape = pow(smoothstep(float(0.85), float(2.5), raw), float(1.35));
    const atten = exp(depth.mul(-0.055)).mul(max(sunDir.y.mul(3), float(0)));

    return shape.mul(atten);
  });
}
