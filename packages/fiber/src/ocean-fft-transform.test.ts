import { describe, it, expect } from "vitest";

// FFT transform correctness — CPU proof of the odd-log2(N) parity fix.
//
// validateFFT(renderer, N) in ocean-fft.ts is the on-device ruler, but it needs
// a WebGPU device (GPU harness, ocean-hardening item 3). The parity bug is not a
// float-precision problem — it is an integer buffer-indexing bug in the ping-pong
// schedule, so it reproduces exactly on the CPU. This suite ports the SAME index
// math as ocean-fft.ts (fillButterfly + _hStep/_vStep/_permute) in f64 and runs
// the SAME two analytic cases validateFFT uses:
//   case 1: a single centre impulse inverse-transforms to a constant 1.
//   case 2: an off-centre impulse inverse-transforms to a complex exponential.
//
// The vertical-pass parity is a toggle (`vFix`) so the suite proves BOTH:
//   - with the fix, all of 64/128/256/512 transform correctly, AND
//   - without it, 128/512 (odd log2 N) are corrupt while 64/256 still pass.
// That second half is the mutant: it binds this test to the exact fix, so
// reverting _vStep to `s % 2` turns 128/512 red here.
//
// This proves the algorithm. The live TSL implementation is proven on-device by
// validateFFT in item 3; keep the two in step.

type Buf = Float64Array; // [re, im] interleaved, length 2*N*N

// Mirror of fillButterfly in ocean-fft.ts. Each of logN*N entries is a vec4:
// [twiddleRe, twiddleIm, indexA, indexB].
function fillButterfly(N: number): Float64Array {
  const logN = Math.log2(N);
  const a = new Float64Array(logN * N * 4);
  for (let s = 0; s < logN; s++) {
    const b = N >> (s + 1);
    for (let j = 0; j < N / 2; j++) {
      const i = (2 * b * Math.floor(j / b) + (j % b)) % N;
      const X = Math.floor(j / b) * b;
      const twRe = Math.cos((2 * Math.PI * X) / N);
      const twIm = -Math.sin((2 * Math.PI * X) / N);
      const put = (col: number, re: number, im: number) => {
        const o = (s * N + col) * 4;
        a[o] = re;
        a[o + 1] = im;
        a[o + 2] = i;
        a[o + 3] = i + b;
      };
      put(j, twRe, twIm);
      put(j + N / 2, -twRe, -twIm);
    }
  }
  return a;
}

// dst[id] = a + tw * b, where tw = (data.x, -data.y). Rows for the horizontal
// pass (butterfly indexed by x, gather along the row), columns for the vertical
// pass (indexed by y, gather down the column) — mirrors _hStep / _vStep.
function step(
  src: Buf,
  dst: Buf,
  s: number,
  N: number,
  bf: Float64Array,
  vertical: boolean,
) {
  for (let id = 0; id < N * N; id++) {
    const x = id % N;
    const y = (id / N) | 0;
    const base = (s * N + (vertical ? y : x)) * 4;
    const twRe = bf[base];
    const twIm = -bf[base + 1];
    const ia = bf[base + 2];
    const ib = bf[base + 3];
    const oa = (vertical ? ia * N + x : y * N + ia) * 2;
    const ob = (vertical ? ib * N + x : y * N + ib) * 2;
    const aRe = src[oa];
    const aIm = src[oa + 1];
    const bRe = src[ob];
    const bIm = src[ob + 1];
    // cmul(tw, b)
    const cRe = twRe * bRe - twIm * bIm;
    const cIm = twRe * bIm + twIm * bRe;
    dst[id * 2] = aRe + cRe;
    dst[id * 2 + 1] = aIm + cIm;
  }
}

// field[id] *= (-1)^(x+y) — mirror of _permute, always acting on `field`.
function permute(field: Buf, N: number) {
  for (let id = 0; id < N * N; id++) {
    const x = id % N;
    const y = (id / N) | 0;
    const sign = 1 - 2 * ((x + y) % 2);
    field[id * 2] *= sign;
    field[id * 2 + 1] *= sign;
  }
}

// Run the 2D inverse transform exactly as evolve() dispatches it: logN
// horizontal stages, logN vertical stages, then permute + read back `field`.
// `vFix` toggles the vertical-pass parity: true = (s + logN) % 2 (the fix),
// false = s % 2 (the bug).
function ifft2d(N: number, fill: (f: Buf) => void, vFix: boolean): Buf {
  const logN = Math.log2(N);
  const bf = fillButterfly(N);
  const field: Buf = new Float64Array(N * N * 2);
  const scratch: Buf = new Float64Array(N * N * 2);
  fill(field);
  for (let s = 0; s < logN; s++) {
    const p = s % 2;
    step(p === 0 ? field : scratch, p === 0 ? scratch : field, s, N, bf, false);
  }
  for (let s = 0; s < logN; s++) {
    const p = (vFix ? s + logN : s) % 2;
    step(p === 0 ? field : scratch, p === 0 ? scratch : field, s, N, bf, true);
  }
  permute(field, N); // permute + readback always use `field`
  return field;
}

// Centre impulse -> constant 1 everywhere.
function errConstant(N: number, vFix: boolean): number {
  const r = ifft2d(
    N,
    (f) => {
      f.fill(0);
      f[((N / 2) * N + N / 2) * 2] = 1;
    },
    vFix,
  );
  let err = 0;
  for (let i = 0; i < N * N; i++)
    err = Math.max(err, Math.abs(r[i * 2] - 1), Math.abs(r[i * 2 + 1]));
  return err;
}

// Off-centre impulse -> complex exponential cos(2*pi*x/N) + i sin(2*pi*x/N).
function errExponential(N: number, vFix: boolean): number {
  const r = ifft2d(
    N,
    (f) => {
      f.fill(0);
      f[((N / 2) * N + (N / 2 + 1)) * 2] = 1;
    },
    vFix,
  );
  let err = 0;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const o = (y * N + x) * 2;
      err = Math.max(
        err,
        Math.abs(r[o] - Math.cos((2 * Math.PI * x) / N)),
        Math.abs(r[o + 1] - Math.sin((2 * Math.PI * x) / N)),
      );
    }
  }
  return err;
}

const ALL = [64, 128, 256, 512] as const;
const EVEN_LOG2 = [64, 256] as const; // log2 = 6, 8
const ODD_LOG2 = [128, 512] as const; // log2 = 7, 9 — the fix's target
const TOL = 1e-6; // f64 reference lands near 1e-12

describe("ocean FFT transform (CPU parity proof)", () => {
  it("transforms every supported resolution correctly, with the fix", () => {
    for (const N of ALL) {
      expect(errConstant(N, true), `N=${N} constant`).toBeLessThan(TOL);
      expect(errExponential(N, true), `N=${N} exponential`).toBeLessThan(TOL);
    }
  });

  it("without the fix, odd-log2 sizes are corrupt (the mutant is caught)", () => {
    for (const N of ODD_LOG2) {
      // The centre impulse should give a constant 1; the bug leaves it far off.
      expect(errConstant(N, false), `N=${N} must be broken`).toBeGreaterThan(0.5);
    }
  });

  it("without the fix, even-log2 sizes still pass (fix is a no-op there)", () => {
    for (const N of EVEN_LOG2) {
      expect(errConstant(N, false), `N=${N}`).toBeLessThan(TOL);
      expect(errExponential(N, false), `N=${N}`).toBeLessThan(TOL);
    }
  });
});
