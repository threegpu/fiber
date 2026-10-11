// Ocean surface material: multi-cascade FFT displacement (vertex) + water
// shading (fragment). Unlit MeshBasicNodeMaterial with manual Fresnel, SSS,
// analytic sky reflection, and Jacobian foam.
// Extracted from vendor/poseidon (MIT, owenyuwono).

import {
  MeshBasicNodeMaterial,
  type Node,
  DoubleSide,
  DataTexture,
  RGBAFormat,
  UnsignedByteType,
  RepeatWrapping,
  LinearFilter,
  LinearMipmapLinearFilter,
} from "three/webgpu";
import {
  Fn,
  positionGeometry,
  positionWorld,
  cameraPosition,
  vec2,
  vec3,
  vec4,
  float,
  texture,
  normalize,
  reflect,
  dot,
  max,
  pow,
  mix,
  saturate,
  abs,
  smoothstep,
  step,
} from "three/tsl";
import type { CascadeOutput } from "./ocean-fft";
import { underwaterColor } from "./ocean-underwater";

// ── Detail texture (CPU procedural noise) ──────────────────────────────
// Seamless tiling fbm noise baked once. Channels:
//   RG = normal perturbation (encoded 0.5-centered)
//   B  = low-frequency value (foam break-up)
//   A  = higher-frequency value

export function makeDetailTexture(size = 512, octaves = 3): DataTexture {
  const rand = new Float32Array(size * size);
  let seed = 1234567;
  const rng = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  for (let i = 0; i < size * size; i++) rand[i] = rng();

  const smooth = (t: number) => t * t * (3 - 2 * t);

  const octave = (u: number, v: number, f: number) => {
    const x = u * f;
    const y = v * f;
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const uu = smooth(x - xi);
    const vv = smooth(y - yi);
    const A = (X: number, Y: number) =>
      rand[(((Y % f) + f) % f) * size + (((X % f) + f) % f)];
    const a = A(xi, yi);
    const b = A(xi + 1, yi);
    const c = A(xi, yi + 1);
    const d = A(xi + 1, yi + 1);
    return a * (1 - uu) * (1 - vv) + b * uu * (1 - vv) + c * (1 - uu) * vv + d * uu * vv;
  };

  const fbm = (u: number, v: number) => {
    let s = 0;
    let amp = 0.5;
    let f = 4;
    for (let o = 0; o < octaves; o++) {
      s += amp * octave(u, v, f);
      amp *= 0.5;
      f *= 2;
    }
    return s;
  };

  const clamp255 = (x: number) => Math.max(0, Math.min(255, Math.round(x)));
  const data = new Uint8Array(size * size * 4);
  const eps = 1 / size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const h = fbm(u, v);
      const hx = fbm(u + eps, v) - fbm(u - eps, v);
      const hy = fbm(u, v + eps) - fbm(u, v - eps);
      const i = (y * size + x) * 4;
      data[i] = clamp255((-hx * 3 * 0.5 + 0.5) * 255);
      data[i + 1] = clamp255((-hy * 3 * 0.5 + 0.5) * 255);
      data[i + 2] = clamp255(h * 255);
      data[i + 3] = clamp255(fbm(u * 2, v * 2) * 255);
    }
  }

  const tex = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.magFilter = LinearFilter;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

// ── Procedural water normal map (for the `simple` tier's WaterMesh) ─────
// A seamless tiling tangent-space normal map baked once. The `simple` tier
// renders three's WaterMesh, which needs a normals texture; the library ships
// no image assets, so we synthesize one from the same fbm as the detail map.
// RGB encodes the tangent-space normal (0.5-centered), mostly +Z (flat).

export function makeWaterNormals(size = 256, octaves = 4): DataTexture {
  const rand = new Float32Array(size * size);
  let seed = 987654321;
  const rng = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  for (let i = 0; i < size * size; i++) rand[i] = rng();

  const smooth = (t: number) => t * t * (3 - 2 * t);
  const octave = (u: number, v: number, f: number) => {
    const x = u * f;
    const y = v * f;
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const uu = smooth(x - xi);
    const vv = smooth(y - yi);
    const A = (X: number, Y: number) =>
      rand[(((Y % f) + f) % f) * size + (((X % f) + f) % f)];
    const a = A(xi, yi);
    const b = A(xi + 1, yi);
    const c = A(xi, yi + 1);
    const d = A(xi + 1, yi + 1);
    return a * (1 - uu) * (1 - vv) + b * uu * (1 - vv) + c * (1 - uu) * vv + d * uu * vv;
  };
  const fbm = (u: number, v: number) => {
    let s = 0;
    let amp = 0.5;
    let f = 4;
    for (let o = 0; o < octaves; o++) {
      s += amp * octave(u, v, f);
      amp *= 0.5;
      f *= 2;
    }
    return s;
  };

  const clamp255 = (x: number) => Math.max(0, Math.min(255, Math.round(x)));
  const data = new Uint8Array(size * size * 4);
  const eps = 1 / size;
  const strength = 2.2; // slope-to-normal gain (higher = choppier normals)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const hx = (fbm(u + eps, v) - fbm(u - eps, v)) * strength;
      const hy = (fbm(u, v + eps) - fbm(u, v - eps)) * strength;
      // Tangent-space normal = normalize(-hx, -hy, 1), remapped to 0..1.
      const nz = 1;
      const inv = 1 / Math.sqrt(hx * hx + hy * hy + nz * nz);
      const i = (y * size + x) * 4;
      data[i] = clamp255((-hx * inv * 0.5 + 0.5) * 255);
      data[i + 1] = clamp255((-hy * inv * 0.5 + 0.5) * 255);
      data[i + 2] = clamp255((nz * inv * 0.5 + 0.5) * 255);
      data[i + 3] = 255;
    }
  }

  const tex = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.magFilter = LinearFilter;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

// ── Analytic sky color (for ocean reflection) ──────────────────────────
// Horizon-zenith gradient + sun disc + halo. Used until the Sky plugin
// provides a PMREM environment map channel.

export interface ShadingUniforms {
  time: any;
  sunDir: any;
  deepColor: any;
  scatterColor: any;
  foamColor: any;
  sssStrength: any;
  foamThreshold: any;
  foamScale: any;
  detail: any;
  horizon: any;
  zenith: any;
  sunColor: any;
  level: any;
}

function skyColor(dir: any, u: ShadingUniforms) {
  const t = smoothstep(float(-0.05), float(0.4), dir.y);
  const grad = mix(u.horizon, u.zenith, t);
  const sd = max(dot(dir, u.sunDir), 0);
  const disc = pow(sd, float(1200)).mul(u.sunColor).mul(8);
  const halo = pow(sd, float(7)).mul(u.sunColor).mul(0.35);
  return grad.add(disc).add(halo);
}

// ── Surface material ───────────────────────────────────────────────────

export function createOceanMaterial(
  cascadeOutputs: CascadeOutput[],
  u: ShadingUniforms,
  detailTex: DataTexture,
  underwater = true,
): MeshBasicNodeMaterial {
  const mat = new MeshBasicNodeMaterial();
  mat.side = DoubleSide;

  const worldXZ = vec2(positionGeometry.x, positionGeometry.y);
  const scales = cascadeOutputs.map((c) => c.lengthScale);

  // Vertex: sum displacement from all cascades, remap XY plane to XZ
  mat.positionNode = Fn(() => {
    const disp = vec3(0).toVar();
    cascadeOutputs.forEach((c, i) => {
      disp.addAssign(
        texture(c.displacement, worldXZ.div(scales[i])).level(float(0)).xyz,
      );
    });
    return vec3(
      positionGeometry.x.add(disp.x),
      disp.y,
      positionGeometry.y.add(disp.z),
    );
  })();

  // Fragment: Fresnel + sky reflection + SSS + foam
  mat.colorNode = Fn(() => {
    const t = u.time;

    // World normal from summed derivative maps (fold-aware slope)
    const d = vec4(0).toVar();
    cascadeOutputs.forEach((c, i) => {
      d.addAssign(texture(c.derivatives, worldXZ.div(scales[i])));
    });
    const slopeX = d.x.div(float(1).add(d.z));
    const slopeZ = d.y.div(float(1).add(d.w));
    const N = normalize(vec3(slopeX.negate(), float(1), slopeZ.negate())).toVar();

    // Sub-grid detail from baked noise, two scrolling scales
    const det1 = texture(detailTex, worldXZ.mul(0.06).add(vec2(t.mul(0.012), t.mul(0.008))))
      .xy.sub(0.5).mul(2);
    const det2 = texture(detailTex, worldXZ.mul(0.17).add(vec2(t.mul(-0.02), t.mul(0.015))))
      .xy.sub(0.5).mul(2);
    const detail = det1.add(det2.mul(0.5)).mul(u.detail);
    N.assign(normalize(N.add(vec3(detail.x, 0, detail.y))));

    // Fresnel (Schlick)
    const V = normalize(cameraPosition.sub(positionWorld));
    const fresnel = float(0.02).add(
      float(0.98).mul(pow(float(1).sub(max(dot(N, V), 0)), 5)),
    );

    // Sky reflection (reflected ray clamped to upper hemisphere)
    const R = reflect(V.negate(), N);
    const reflection = skyColor(
      normalize(vec3(R.x, abs(R.y).max(0.02), R.z)),
      u,
    );

    // Deep water body + subsurface scatter on sunlit crests
    const heightFactor = saturate(positionWorld.y.mul(0.5).add(0.4));
    const H = normalize(N.negate().add(u.sunDir));
    // u.sssStrength is `any`, which makes TS type this chain vec3; it is a float.
    const sss = pow(saturate(dot(V, H.negate())), 4)
      .mul(u.sssStrength)
      .mul(heightFactor) as unknown as Node<"float">;
    const body = mix(u.deepColor, u.scatterColor, saturate(float(0.12).add(sss)));
    const water = mix(body, reflection, fresnel);

    // Foam from Jacobian (skip finest cascade to avoid constant speckle)
    const foamRaw = float(0).toVar();
    cascadeOutputs.forEach((c, i) => {
      if (i >= cascadeOutputs.length - 1) return;
      const turb = texture(c.displacement, worldXZ.div(scales[i])).w;
      foamRaw.addAssign(
        saturate(u.foamThreshold.sub(turb).mul(u.foamScale)),
      );
    });
    const coverage = smoothstep(float(0.2), float(0.9), foamRaw);

    // Bubbly foam structure from detail noise, shaded as near-Lambertian
    const fb1 = texture(detailTex, worldXZ.mul(0.45).add(vec2(t.mul(0.03), t.mul(0.02)))).b;
    const fb2 = texture(detailTex, worldXZ.mul(1.6).add(vec2(t.mul(-0.05), t.mul(0.04)))).a;
    const bubbles = saturate(fb1.mul(0.7).add(fb2.mul(0.5)).add(0.2));
    const foamLight = float(0.55).add(saturate(dot(N, u.sunDir)).mul(0.6));
    const foamShaded = u.foamColor.mul(foamLight).mul(bubbles);

    const aboveWater = mix(water, foamShaded, coverage);

    // Underwater: Snell's window + TIR when camera is below the surface.
    // Gated per tier — `full` enables it, `surface`/`choppy` skip the branch
    // entirely so the graph never pays for the refraction path.
    if (!underwater) return aboveWater;
    const skyFn = (dir: any) => skyColor(dir, u);
    const belowWater = underwaterColor(N, V, skyFn, u.scatterColor, foamShaded, coverage);
    const facing = step(float(0), dot(N, V));
    return mix(belowWater, aboveWater, facing);
  })();

  return mat;
}
