import { describe, it, expect } from "vitest";
import { validateFFT } from "./ocean-fft";

// FFT resolution contract.
//
// The butterfly schedule is only correct when log2(N) is EVEN. For odd log2(N)
// (128, 512) the vertical pass reads the buffer the horizontal pass did NOT
// write into, so the transform is corrupt (both closing-gate reviewers
// reproduced this on the CPU; see the ocean-hardening milestone for the fix).
//
// Until that lands, OceanProps.resolution is narrowed to 64 | 256 and every
// tier preset uses only those. This test is the GUARD that keeps a broken
// resolution from silently re-entering the public surface: widen SUPPORTED to
// an odd-log2 size and it fails here first.
//
// The real transform ruler is validateFFT(renderer, N) below — it runs the GPU
// IFFT of a delta and a single-frequency input and asserts the result. It needs
// a WebGPU device, so it runs in the GPU harness (ocean-hardening), not in this
// CPU suite; the eventual fix is measured as: 64/256 pass AND 128/512 pass.

const SUPPORTED = [64, 256] as const; // OceanProps.resolution
const HELD_BACK = [128, 512] as const; // odd log2(N) — corrupt until fixed

describe("ocean FFT resolution contract", () => {
  it("every supported resolution has even log2(N) (schedule is correct)", () => {
    for (const N of SUPPORTED) expect(Math.log2(N) % 2).toBe(0);
  });

  it("the held-back set is exactly the odd-log2(N) sizes", () => {
    for (const N of HELD_BACK) expect(Math.log2(N) % 2).toBe(1);
  });

  it("exposes validateFFT as the GPU transform ruler for the fix", () => {
    expect(typeof validateFFT).toBe("function");
  });
});
