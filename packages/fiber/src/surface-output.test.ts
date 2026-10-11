import * as THREE from "three/webgpu";
import { describe, expect, it } from "vitest";
import { surfaceOutputType as defaultType } from "./surface-output";
import { surfaceOutputType as iosType } from "./surface-output.ios";

// What the iOS compositor did to an rgba16float surface: it read the stored
// sRGB display value as linear light and encoded it once more.
const encodedAgain = (code: number) =>
  Math.round(THREE.ColorManagement.convert(new THREE.Color(code / 255, 0, 0),
    THREE.LinearSRGBColorSpace, THREE.SRGBColorSpace).r * 255);

describe("native surface output type", () => {
  it("explains the iOS steelblue reading: one extra sRGB encode", () => {
    // Measured on the iOS simulator before this fix: steelblue bars read
    // (143, 189, 219) and (143, 189, 218), never (70, 130, 180).
    expect([70, 130, 180].map(encodedAgain)).toEqual([143, 189, 219]);
  });

  it("uses an 8-bit surface on iOS, whose CAMetalLayer shows values as written", () => {
    // Dawn's Metal surface ignores SurfaceColorManagement, so an rgba16float
    // CAMetalLayer keeps a nil colorspace and Core Animation reads it as
    // linear. Three requests bgra8unorm for UnsignedByteType.
    expect(iosType).toBe(THREE.UnsignedByteType);
  });

  it("keeps half-float on other native surfaces (Android reads it exactly)", () => {
    expect(defaultType).toBe(THREE.HalfFloatType);
  });
});
