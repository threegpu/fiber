import { describe, it, expect } from "vitest";
import { isSupportedResolution } from "./ocean-fft";

// FFT resolution contract.
//
// The butterfly schedule is only correct when log2(N) is EVEN. For odd log2(N)
// (128, 512) the vertical pass reads the buffer the horizontal pass did NOT
// write into, so the transform is corrupt (both closing-gate reviewers
// reproduced this on the CPU; see the ocean-hardening milestone for the fix).
//
// isSupportedResolution is the RUNTIME guard, and the OceanFFT constructor
// throws through it — so a JS caller passing 128, or a tier preset edited to an
// odd-log2 size, fails loudly at mount instead of rendering a corrupt surface.
// This suite is the behavioural test of that single choke: it drives the guard
// with real accept and reject inputs, so neutering it to always-accept turns
// this red. (The tier presets live in ocean.tsx, a React/WebGPU module that will
// not load in a CPU suite; the constructor throw is their runtime backstop.)
//
// The real transform ruler is validateFFT(renderer, N) in ocean-fft.ts — it runs
// the GPU IFFT of a delta and a single-frequency input and asserts the result.
// It needs a WebGPU device, so it runs in the GPU harness (ocean-hardening), not
// this CPU suite; the eventual fix is measured as: 64/256 pass AND 128/512 pass.

describe("ocean FFT resolution guard", () => {
  it("accepts even-log2 powers of two", () => {
    expect(isSupportedResolution(64)).toBe(true);
    expect(isSupportedResolution(256)).toBe(true);
  });

  it("rejects odd-log2 sizes, non-powers-of-two, and non-positive values", () => {
    expect(isSupportedResolution(128)).toBe(false); // odd log2(N) — held back
    expect(isSupportedResolution(512)).toBe(false); // odd log2(N) — held back
    expect(isSupportedResolution(100)).toBe(false); // not a power of two
    expect(isSupportedResolution(0)).toBe(false);
    expect(isSupportedResolution(-64)).toBe(false);
  });
});
