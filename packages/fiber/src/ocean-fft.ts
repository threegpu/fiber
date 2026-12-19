// FFT ocean compute pipeline: Tessendorf spectrum → Stockham butterfly IFFT →
// displacement/derivative maps with Jacobian foam.
// Extracted from vendor/poseidon (MIT, owenyuwono). All compute runs in TSL.

import {
  StorageTexture,
  HalfFloatType,
  RepeatWrapping,
} from "three/webgpu";
import {
  Fn,
  instanceIndex,
  uniform,
  int,
  uint,
  float,
  vec2,
  vec4,
  uvec2,
  sin,
  cos,
  atan,
  sqrt,
  exp,
  pow,
  abs,
  tanh,
  cosh,
  min,
  max,
  step,
  mix,
  length,
  attributeArray,
  textureStore,
} from "three/tsl";

// ── Public types ───────────────────────────────────────────────────────

export interface OceanFFTConfig {
  resolution: number;
  cascadeCount: number;
  windSpeed: number;
  windDirection: number;
  fetch: number;
  depth: number;
  swell: number;
  swellDirection: number;
  directionality: number;
  amplitude: number;
  choppiness: number;
  foamDecay: number;
}

export const FFT_DEFAULTS: OceanFFTConfig = {
  resolution: 256,
  cascadeCount: 3,
  windSpeed: 10,
  windDirection: 180,
  fetch: 500,
  depth: 200,
  swell: 0.3,
  swellDirection: 220,
  directionality: 0.7,
  amplitude: 1,
  choppiness: 1.5,
  foamDecay: 0.1,
};

/**
 * FFT resolutions the butterfly schedule handles correctly: a power of two with
 * EVEN log2(N). For odd log2(N) (128, 512) the vertical pass reads the buffer
 * the horizontal pass did not write, so the transform is corrupt. Those sizes
 * are held back pending the fix (see the ocean-hardening milestone). This is the
 * runtime guard the OceanFFT constructor enforces — TypeScript narrows the
 * public prop, but a JS caller reaches the constructor with any number.
 */
export function isSupportedResolution(n: number): boolean {
  return (
    Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0 && Math.log2(n) % 2 === 0
  );
}

export interface CascadeOutput {
  displacement: StorageTexture;
  derivatives: StorageTexture;
  lengthScale: number;
}

// ── Gaussian noise (CPU, Box-Muller) ───────────────────────────────────

function gaussianNoise(N: number): Float32Array {
  const data = new Float32Array(N * N * 2);
  for (let i = 0; i < N * N; i++) {
    const u1 = Math.max(Math.random(), 1e-7);
    const u2 = Math.random();
    const r = Math.sqrt(-2.0 * Math.log(u1));
    data[i * 2] = r * Math.cos(2.0 * Math.PI * u2);
    data[i * 2 + 1] = r * Math.sin(2.0 * Math.PI * u2);
  }
  return data;
}

// ── Complex multiply (TSL) ─────────────────────────────────────────────

const cmul = (a: any, b: any) =>
  vec2(a.x.mul(b.x).sub(a.y.mul(b.y)), a.x.mul(b.y).add(a.y.mul(b.x)));

// ── Spectrum math (TSL nodes) ──────────────────────────────────────────
// Horvath 2015 — JONSWAP + TMA + Donelan-Banner directional spreading.

function frequency(k: any, g: any, depth: any) {
  return sqrt(g.mul(k).mul(tanh(min(k.mul(depth), float(20)))));
}

function frequencyDerivative(k: any, g: any, depth: any) {
  const th = tanh(min(k.mul(depth), float(20)));
  const ch = cosh(k.mul(depth));
  const f = frequency(k, g, depth);
  return g.mul(depth.mul(k).div(ch).div(ch).add(th)).div(f).div(2);
}

function normalisationFactor(s: any) {
  const s2 = s.mul(s);
  const s3 = s2.mul(s);
  const s4 = s3.mul(s);
  const a = s4
    .mul(-0.000564)
    .add(s3.mul(0.00776))
    .add(s2.mul(-0.044))
    .add(s.mul(0.192))
    .add(0.163);
  const b = s4
    .mul(-4.8e-8)
    .add(s3.mul(1.07e-5))
    .add(s2.mul(-9.53e-4))
    .add(s.mul(5.9e-2))
    .add(3.93e-1);
  return mix(a, b, step(float(5), s));
}

function cosine2s(theta: any, s: any) {
  return normalisationFactor(s).mul(pow(abs(cos(theta.mul(0.5))), s.mul(2)));
}

function spreadPower(omega: any, peakOmega: any) {
  const hi = pow(abs(omega.div(peakOmega)), float(-2.5)).mul(9.77);
  const lo = pow(abs(omega.div(peakOmega)), float(5)).mul(6.97);
  return mix(lo, hi, step(peakOmega, omega));
}

interface SpectrumSet {
  scale: any;
  angle: any;
  spreadBlend: any;
  swell: any;
  alpha: any;
  peakOmega: any;
  gamma: any;
  shortWavesFade: any;
}

function directionSpectrum(theta: any, omega: any, p: SpectrumSet) {
  const s = spreadPower(omega, p.peakOmega).add(
    tanh(min(omega.div(p.peakOmega), float(20)))
      .mul(16)
      .mul(p.swell)
      .mul(p.swell),
  );
  const base = cos(theta).mul(cos(theta)).mul(2.0 / Math.PI);
  return mix(base, cosine2s(theta.sub(p.angle), s), p.spreadBlend);
}

function tmaCorrection(omega: any, g: any, depth: any) {
  const omegaH = omega.mul(sqrt(depth.div(g)));
  const c1 = omegaH.mul(omegaH).mul(0.5);
  const tw = float(2).sub(omegaH);
  const c2 = float(1).sub(tw.mul(tw).mul(0.5));
  return mix(
    c1,
    mix(c2, float(1), step(float(2), omegaH)),
    step(float(1), omegaH),
  );
}

function jonswap(omega: any, g: any, depth: any, p: SpectrumSet) {
  const sigma = mix(float(0.07), float(0.09), step(p.peakOmega, omega));
  const dw = omega.sub(p.peakOmega);
  const r = exp(
    dw
      .mul(dw)
      .mul(-1)
      .div(sigma.mul(sigma).mul(p.peakOmega).mul(p.peakOmega).mul(2)),
  );
  const oo = float(1).div(omega);
  const oo2 = oo.mul(oo);
  const oo5 = oo2.mul(oo2).mul(oo);
  const po = p.peakOmega.div(omega);
  const po2 = po.mul(po);
  const po4 = po2.mul(po2);
  return p.scale
    .mul(tmaCorrection(omega, g, depth))
    .mul(p.alpha)
    .mul(g)
    .mul(g)
    .mul(oo5)
    .mul(exp(po4.mul(-1.25)))
    .mul(pow(p.gamma, r));
}

function shortWavesFade(kLen: any, p: SpectrumSet) {
  return exp(p.shortWavesFade.mul(p.shortWavesFade).mul(kLen).mul(kLen).mul(-1));
}

// ── Spectrum uniforms ──────────────────────────────────────────────────

interface SharedUniforms {
  g: any;
  depth: any;
  local: SpectrumSet;
  swell: SpectrumSet;
}

function spectrumUniformSet(): SpectrumSet {
  return {
    scale: uniform(0),
    angle: uniform(0),
    spreadBlend: uniform(0),
    swell: uniform(0),
    alpha: uniform(0),
    peakOmega: uniform(0),
    gamma: uniform(0),
    shortWavesFade: uniform(0),
  };
}

function createSharedUniforms(): SharedUniforms {
  return {
    g: uniform(9.81),
    depth: uniform(500),
    local: spectrumUniformSet(),
    swell: spectrumUniformSet(),
  };
}

const G = 9.81;

function fillSet(u: SpectrumSet, cfg: {
  scale: number;
  windSpeed: number;
  windDirection: number;
  fetch: number;
  spreadBlend: number;
  swell: number;
  peakEnhancement: number;
  shortWavesFade: number;
}) {
  u.scale.value = cfg.scale;
  u.angle.value = (cfg.windDirection * Math.PI) / 180;
  u.spreadBlend.value = cfg.spreadBlend;
  u.swell.value = Math.min(Math.max(cfg.swell, 0.01), 1);
  u.alpha.value =
    0.076 * Math.pow((G * cfg.fetch) / (cfg.windSpeed * cfg.windSpeed), -0.22);
  u.peakOmega.value =
    22 * Math.pow((cfg.windSpeed * cfg.fetch) / (G * G), -0.33);
  u.gamma.value = cfg.peakEnhancement;
  u.shortWavesFade.value = cfg.shortWavesFade;
}

function applyConfig(shared: SharedUniforms, cfg: OceanFFTConfig) {
  shared.g.value = G;
  shared.depth.value = cfg.depth;
  fillSet(shared.local, {
    scale: cfg.amplitude,
    windSpeed: cfg.windSpeed,
    windDirection: cfg.windDirection,
    fetch: cfg.fetch * 1000,
    spreadBlend: cfg.directionality,
    swell: cfg.swell * 0.5,
    peakEnhancement: 3.3,
    shortWavesFade: 0.02,
  });
  fillSet(shared.swell, {
    scale: cfg.swell,
    windSpeed: Math.max(cfg.windSpeed * 0.3, 1),
    windDirection: cfg.swellDirection,
    fetch: cfg.fetch * 3000,
    spreadBlend: cfg.directionality,
    swell: 1,
    peakEnhancement: 3.3,
    shortWavesFade: 0.01,
  });
}

// ── Spectrum compute kernels ───────────────────────────────────────────

function buildInitialSpectrum(opts: {
  N: number;
  noise: any;
  h0k: any;
  wavesData: any;
  shared: SharedUniforms;
  deltaK: any;
  cutoffLow: any;
  cutoffHigh: any;
}) {
  const { N, noise, h0k, wavesData, shared, deltaK, cutoffLow, cutoffHigh } =
    opts;
  return Fn(() => {
    const id = instanceIndex;
    const x = id.mod(uint(N));
    const y = id.div(uint(N));
    const nx = float(int(x).sub(N / 2));
    const nz = float(int(y).sub(N / 2));
    const k = vec2(nx, nz).mul(deltaK);
    const kLen = length(k);
    const kSafe = max(kLen, cutoffLow);
    const angle = atan(k.y, k.x.add(1e-9));
    const omega = frequency(kSafe, shared.g, shared.depth);
    const dOmega = frequencyDerivative(kSafe, shared.g, shared.depth);

    const spectrum = jonswap(omega, shared.g, shared.depth, shared.local)
      .mul(directionSpectrum(angle, omega, shared.local))
      .mul(shortWavesFade(kSafe, shared.local))
      .add(
        jonswap(omega, shared.g, shared.depth, shared.swell)
          .mul(directionSpectrum(angle, omega, shared.swell))
          .mul(shortWavesFade(kSafe, shared.swell)),
      );

    const inBand = step(cutoffLow, kLen).mul(step(kLen, cutoffHigh));
    const amp = sqrt(
      spectrum.mul(2).mul(abs(dOmega)).div(kSafe).mul(deltaK).mul(deltaK),
    );
    h0k.element(id).assign(noise.element(id).mul(amp).mul(inBand));
    wavesData
      .element(id)
      .assign(vec4(k.x, float(1).div(kSafe), k.y, omega));
  })().compute(N * N);
}

function buildConjugate(opts: { N: number; h0k: any; h0: any }) {
  const { N, h0k, h0 } = opts;
  return Fn(() => {
    const id = instanceIndex;
    const x = id.mod(uint(N));
    const y = id.div(uint(N));
    const xm = uint(N).sub(x).mod(uint(N));
    const ym = uint(N).sub(y).mod(uint(N));
    const idConj = ym.mul(uint(N)).add(xm);
    const a = h0k.element(id);
    const b = h0k.element(idConj);
    h0.element(id).assign(vec4(a.x, a.y, b.x, b.y.negate()));
  })().compute(N * N);
}

function buildTimeDependent(opts: {
  N: number;
  h0: any;
  wavesData: any;
  DxDz: any;
  DyDxz: any;
  DyxDyz: any;
  DxxDzz: any;
  time: any;
}) {
  const { N, h0, wavesData, DxDz, DyDxz, DyxDyz, DxxDzz, time } = opts;
  return Fn(() => {
    const id = instanceIndex;
    const wave = wavesData.element(id);
    const phase = wave.w.mul(time);
    const ex = vec2(cos(phase), sin(phase));
    const h0v = h0.element(id);
    const h = cmul(h0v.xy, ex).add(cmul(h0v.zw, vec2(ex.x, ex.y.negate())));
    const ih = vec2(h.y.negate(), h.x);

    const dispX = ih.mul(wave.x).mul(wave.y);
    const dispY = h;
    const dispZ = ih.mul(wave.z).mul(wave.y);
    const dispXdx = h.mul(wave.x).mul(wave.x).mul(wave.y).negate();
    const dispYdx = ih.mul(wave.x);
    const dispZdx = h.mul(wave.x).mul(wave.z).mul(wave.y).negate();
    const dispYdz = ih.mul(wave.z);
    const dispZdz = h.mul(wave.z).mul(wave.z).mul(wave.y).negate();

    DxDz.element(id).assign(
      vec2(dispX.x.sub(dispZ.y), dispX.y.add(dispZ.x)),
    );
    DyDxz.element(id).assign(
      vec2(dispY.x.sub(dispZdx.y), dispY.y.add(dispZdx.x)),
    );
    DyxDyz.element(id).assign(
      vec2(dispYdx.x.sub(dispYdz.y), dispYdx.y.add(dispYdz.x)),
    );
    DxxDzz.element(id).assign(
      vec2(dispXdx.x.sub(dispZdz.y), dispXdx.y.add(dispZdz.x)),
    );
  })().compute(N * N);
}

// ── FFT butterfly ──────────────────────────────────────────────────────
// Stockham IFFT: precomputed twiddle table, log2(N) horizontal + vertical
// passes, final (-1)^(x+y) permute. Each step is a separate compute()
// call (WebGPU has no in-pass barrier).

function fillButterfly(array: Float32Array, N: number) {
  const logN = Math.log2(N);
  for (let s = 0; s < logN; s++) {
    const b = N >> (s + 1);
    for (let j = 0; j < N / 2; j++) {
      const i = (2 * b * Math.floor(j / b) + (j % b)) % N;
      const X = Math.floor(j / b) * b;
      const twRe = Math.cos((2 * Math.PI * X) / N);
      const twIm = -Math.sin((2 * Math.PI * X) / N);
      const put = (col: number, re: number, im: number) => {
        const o = (s * N + col) * 4;
        array[o] = re;
        array[o + 1] = im;
        array[o + 2] = i;
        array[o + 3] = i + b;
      };
      put(j, twRe, twIm);
      put(j + N / 2, -twRe, -twIm);
    }
  }
}

class FFT {
  N: number;
  logN: number;
  butterfly: any;

  constructor(N: number) {
    this.N = N;
    this.logN = Math.log2(N);
    this.butterfly = attributeArray(this.logN * N, "vec4");
    fillButterfly(this.butterfly.value.array, N);
    this.butterfly.value.needsUpdate = true;
  }

  _hStep(field: any, scratch: any, s: number) {
    const N = this.N;
    const src = s % 2 === 0 ? field : scratch;
    const dst = s % 2 === 0 ? scratch : field;
    const bf = this.butterfly;
    return Fn(() => {
      const id = instanceIndex;
      const x = id.mod(uint(N));
      const y = id.div(uint(N));
      const data = bf.element(uint(s * N).add(x));
      const tw = vec2(data.x, data.y.negate());
      const a = src.element(y.mul(N).add(uint(data.z)));
      const b = src.element(y.mul(N).add(uint(data.w)));
      dst.element(id).assign(a.add(cmul(tw, b)));
    })().compute(N * N);
  }

  _vStep(field: any, scratch: any, s: number) {
    const N = this.N;
    // Continue the horizontal pass's ping-pong instead of restarting it. After
    // logN horizontal stages the data sits in `field` for even logN but in
    // `scratch` for odd logN (128, 512). Restarting the vertical parity at 0
    // made V read `field` every time, so odd-logN V read the buffer H never
    // wrote, and the result landed in `scratch` while permute/readback use
    // `field`. Offsetting by logN makes V read H's real output and leaves the
    // final result in `field` at every N. No-op for even logN (64, 256).
    const p = (s + this.logN) % 2;
    const src = p === 0 ? field : scratch;
    const dst = p === 0 ? scratch : field;
    const bf = this.butterfly;
    return Fn(() => {
      const id = instanceIndex;
      const x = id.mod(uint(N));
      const y = id.div(uint(N));
      const data = bf.element(uint(s * N).add(y));
      const tw = vec2(data.x, data.y.negate());
      const a = src.element(uint(data.z).mul(N).add(x));
      const b = src.element(uint(data.w).mul(N).add(x));
      dst.element(id).assign(a.add(cmul(tw, b)));
    })().compute(N * N);
  }

  _permute(field: any) {
    const N = this.N;
    return Fn(() => {
      const id = instanceIndex;
      const x = id.mod(uint(N));
      const y = id.div(uint(N));
      const sign = float(1).sub(float(x.add(y).mod(uint(2))).mul(2));
      field.element(id).assign(field.element(id).mul(sign));
    })().compute(N * N);
  }

  buildField(field: any, scratch: any) {
    const h = [];
    const v = [];
    for (let s = 0; s < this.logN; s++) {
      h.push(this._hStep(field, scratch, s));
      v.push(this._vStep(field, scratch, s));
    }
    return { h, v, permute: this._permute(field) };
  }
}

// ── Map assembly ───────────────────────────────────────────────────────
// Packs spatial-domain IFFT buffers into sampled StorageTextures and
// accumulates Jacobian foam.

function mapTexture(N: number): StorageTexture {
  const tex = new StorageTexture(N, N);
  tex.type = HalfFloatType;
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  return tex;
}

function createCascadeMaps(
  cascade: Cascade,
  opts: { N: number; lambda: any; dt: any; foamDecay: any },
) {
  const { N, lambda, dt, foamDecay } = opts;
  const displacement = mapTexture(N);
  const derivatives = mapTexture(N);
  const turbulence = attributeArray(N * N, "float");
  turbulence.value.array.fill(1.0);
  turbulence.value.needsUpdate = true;

  const assemble = Fn(() => {
    const id = instanceIndex;
    const coord = uvec2(id.mod(uint(N)), id.div(uint(N)));
    const cDxDz = cascade.DxDz.element(id);
    const cDyDxz = cascade.DyDxz.element(id);
    const cDyxDyz = cascade.DyxDyz.element(id);
    const cDxxDzz = cascade.DxxDzz.element(id);

    const jxx = float(1).add(lambda.mul(cDxxDzz.x));
    const jzz = float(1).add(lambda.mul(cDxxDzz.y));
    const jxz = lambda.mul(cDyDxz.y);
    const J = jxx.mul(jzz).sub(jxz.mul(jxz));

    const prev = turbulence.element(id);
    const turb = min(J, prev.add(dt.mul(foamDecay).div(max(J, float(0.5)))));
    turbulence.element(id).assign(turb);

    textureStore(
      displacement,
      coord,
      vec4(cDxDz.x.mul(lambda), cDyDxz.x, cDxDz.y.mul(lambda), turb),
    ).toWriteOnly();
    textureStore(
      derivatives,
      coord,
      vec4(
        cDyxDyz.x,
        cDyxDyz.y,
        cDxxDzz.x.mul(lambda),
        cDxxDzz.y.mul(lambda),
      ),
    ).toWriteOnly();
  })().compute(N * N);

  return { displacement, derivatives, turbulence, assemble };
}

// ── Cascade (internal) ─────────────────────────────────────────────────

const FIELD_NAMES = ["DxDz", "DyDxz", "DyxDyz", "DxxDzz"] as const;

class Cascade {
  N: number;
  lengthScale: number;
  deltaK: any;
  cutoffLow: any;
  cutoffHigh: any;
  h0k: any;
  h0: any;
  wavesData: any;
  DxDz: any;
  DyDxz: any;
  DyxDyz: any;
  DxxDzz: any;
  kInitial: any;
  kConjugate: any;
  kTimeDependent: any;
  displacement!: StorageTexture;
  derivatives!: StorageTexture;

  constructor(opts: {
    N: number;
    shared: SharedUniforms;
    noise: any;
    lengthScale: number;
    cutoffLow: number;
    cutoffHigh: number;
    time: any;
  }) {
    const { N, shared, noise, lengthScale, cutoffLow, cutoffHigh, time } = opts;
    this.N = N;
    this.lengthScale = lengthScale;
    this.deltaK = uniform((2 * Math.PI) / lengthScale);
    this.cutoffLow = uniform(cutoffLow);
    this.cutoffHigh = uniform(cutoffHigh);

    const n2 = N * N;
    this.h0k = attributeArray(n2, "vec2");
    this.h0 = attributeArray(n2, "vec4");
    this.wavesData = attributeArray(n2, "vec4");
    this.DxDz = attributeArray(n2, "vec2");
    this.DyDxz = attributeArray(n2, "vec2");
    this.DyxDyz = attributeArray(n2, "vec2");
    this.DxxDzz = attributeArray(n2, "vec2");

    this.kInitial = buildInitialSpectrum({
      N,
      noise,
      h0k: this.h0k,
      wavesData: this.wavesData,
      shared,
      deltaK: this.deltaK,
      cutoffLow: this.cutoffLow,
      cutoffHigh: this.cutoffHigh,
    });
    this.kConjugate = buildConjugate({ N, h0k: this.h0k, h0: this.h0 });
    this.kTimeDependent = buildTimeDependent({
      N,
      h0: this.h0,
      wavesData: this.wavesData,
      DxDz: this.DxDz,
      DyDxz: this.DyDxz,
      DyxDyz: this.DyxDyz,
      DxxDzz: this.DxxDzz,
      time,
    });
  }
}

// ── OceanFFT (public API) ──────────────────────────────────────────────

const LENGTH_SCALES = [250, 17, 5];
const BOUNDARY_FACTOR = 6;

export class OceanFFT {
  readonly cascadeOutputs: CascadeOutput[];

  private renderer: any;
  private N: number;
  private time: any;
  private lambda: any;
  private dt: any;
  private foamDecayU: any;
  private shared: SharedUniforms;
  private cascades: Cascade[];
  private timeDepGroup: any[];
  private stepGroups: any[][];
  private assembleGroup: any[];
  // Every storage buffer and compute node this instance allocates, so dispose()
  // can release them all — not just the two output textures per cascade. The
  // whole OceanFFT is recreated on a resolution or cascade-count change (a keyed
  // useMemo remount), so anything left undisposed leaks on every tier switch.
  private disposables: { dispose(): void }[] = [];
  private disposed = false;

  constructor(renderer: unknown, config: OceanFFTConfig = FFT_DEFAULTS) {
    this.renderer = renderer;
    this.N = config.resolution;
    if (!isSupportedResolution(this.N)) {
      throw new Error(
        `[@threegpu/fiber] OceanFFT resolution ${this.N} is unsupported: ` +
          `use a power of two with even log2(N) (64, 256). 128 and 512 are held ` +
          `back pending the odd-log2(N) transform fix (ocean-hardening milestone).`,
      );
    }
    this.time = uniform(0);
    this.lambda = uniform(config.choppiness);
    this.dt = uniform(1 / 60);
    this.foamDecayU = uniform(config.foamDecay);

    this.shared = createSharedUniforms();
    applyConfig(this.shared, config);

    const noiseData = gaussianNoise(this.N);
    const noise = attributeArray(this.N * this.N, "vec2");
    noise.value.array.set(noiseData);
    noise.value.needsUpdate = true;

    const count = Math.min(config.cascadeCount, LENGTH_SCALES.length);
    const boundary = (i: number) =>
      ((2 * Math.PI) / LENGTH_SCALES[i]) * BOUNDARY_FACTOR;

    this.cascades = [];
    for (let i = 0; i < count; i++) {
      this.cascades.push(
        new Cascade({
          N: this.N,
          shared: this.shared,
          noise,
          lengthScale: LENGTH_SCALES[i],
          cutoffLow: i === 0 ? 1e-4 : boundary(i),
          cutoffHigh: i === count - 1 ? 9999 : boundary(i + 1),
          time: this.time,
        }),
      );
    }

    const fft = new FFT(this.N);
    this.timeDepGroup = this.cascades.map((c) => c.kTimeDependent);
    const ffts: { h: any[]; v: any[]; permute: any }[] = [];
    const scratches: any[] = [];
    for (const c of this.cascades) {
      for (const name of FIELD_NAMES) {
        const scratch = attributeArray(this.N * this.N, "vec2");
        scratches.push(scratch);
        ffts.push(fft.buildField(c[name], scratch));
      }
    }
    this.stepGroups = [];
    for (let s = 0; s < fft.logN; s++)
      this.stepGroups.push(ffts.map((f) => f.h[s]));
    for (let s = 0; s < fft.logN; s++)
      this.stepGroups.push(ffts.map((f) => f.v[s]));
    this.stepGroups.push(ffts.map((f) => f.permute));

    this.assembleGroup = [];
    this.cascadeOutputs = [];
    const turbulences: any[] = [];
    for (const c of this.cascades) {
      const maps = createCascadeMaps(c, {
        N: this.N,
        lambda: this.lambda,
        dt: this.dt,
        foamDecay: this.foamDecayU,
      });
      c.displacement = maps.displacement;
      c.derivatives = maps.derivatives;
      turbulences.push(maps.turbulence);
      this.assembleGroup.push(maps.assemble);
      this.cascadeOutputs.push({
        displacement: maps.displacement,
        derivatives: maps.derivatives,
        lengthScale: c.lengthScale,
      });
    }

    // Every storage buffer and compute node, for dispose(). Textures are freed
    // separately via cascadeOutputs. kTimeDependent also lives in timeDepGroup
    // but is listed here once; the groups hold the same node objects, so each is
    // disposed exactly once.
    const cascadeBuffers = this.cascades.flatMap((c) => [
      c.h0k,
      c.h0,
      c.wavesData,
      c.DxDz,
      c.DyDxz,
      c.DyxDyz,
      c.DxxDzz,
    ]);
    const cascadeNodes = this.cascades.flatMap((c) => [
      c.kInitial,
      c.kConjugate,
      c.kTimeDependent,
    ]);
    this.disposables = [
      noise,
      fft.butterfly,
      ...scratches,
      ...turbulences,
      ...cascadeBuffers,
      ...cascadeNodes,
      ...this.stepGroups.flat(),
      ...this.assembleGroup,
    ];
  }

  async initSpectrum(): Promise<void> {
    await this.computeSpectrum();
  }

  // Stops once disposed: a compute after dispose() would allocate its freed resources again, with no owner.
  private async computeSpectrum(): Promise<void> {
    for (const c of this.cascades) {
      for (const pass of [c.kInitial, c.kConjugate]) {
        if (this.disposed) return;
        await this.renderer.computeAsync(pass);
      }
    }
  }

  async updateSpectrum(config: Partial<OceanFFTConfig>): Promise<void> {
    const full = { ...FFT_DEFAULTS, ...config };
    applyConfig(this.shared, full);
    this.lambda.value = full.choppiness;
    this.foamDecayU.value = full.foamDecay;
    await this.computeSpectrum();
  }

  evolve(time: number, dt = 1 / 60): void {
    if (this.disposed) return;
    this.time.value = time;
    this.dt.value = dt;
    this.renderer.compute(this.timeDepGroup);
    for (const group of this.stepGroups) this.renderer.compute(group);
    this.renderer.compute(this.assembleGroup);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const out of this.cascadeOutputs) {
      out.displacement.dispose();
      out.derivatives.dispose();
    }
    for (const d of this.disposables) d.dispose();
  }
}

// ── Validation ─────────────────────────────────────────────────────────
// Inverse-transform two known spectra and compare against the analytic
// spatial result. Independent of the ocean — pure FFT correctness check.

export async function validateFFT(
  renderer: unknown,
  N: number,
): Promise<{ pass: boolean; err1: number; err2: number }> {
  const fft = new FFT(N);
  const r = renderer as any;

  async function ifftOf(
    fill: (a: Float32Array) => void,
  ): Promise<Float32Array> {
    const field = attributeArray(N * N, "vec2");
    const scratch = attributeArray(N * N, "vec2");
    const k = fft.buildField(field, scratch);
    fill(field.value.array as Float32Array);
    field.value.needsUpdate = true;
    for (const s of k.h) r.compute(s);
    for (const s of k.v) r.compute(s);
    r.compute(k.permute);
    return new Float32Array(await r.getArrayBufferAsync(field.value));
  }

  const r1 = await ifftOf((a) => {
    a.fill(0);
    const c = ((N / 2) * N + N / 2) * 2;
    a[c] = 1;
  });
  let err1 = 0;
  for (let i = 0; i < N * N; i++)
    err1 = Math.max(err1, Math.abs(r1[i * 2] - 1), Math.abs(r1[i * 2 + 1]));

  const r2 = await ifftOf((a) => {
    a.fill(0);
    const c = ((N / 2) * N + (N / 2 + 1)) * 2;
    a[c] = 1;
  });
  let err2 = 0;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const o = (y * N + x) * 2;
      err2 = Math.max(
        err2,
        Math.abs(r2[o] - Math.cos((2 * Math.PI * x) / N)),
        Math.abs(r2[o + 1] - Math.sin((2 * Math.PI * x) / N)),
      );
    }
  }

  return { pass: err1 < 1e-3 && err2 < 1e-3, err1, err2 };
}
