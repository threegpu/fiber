/** The exposure that maps a 1000-lux, 18% Lambertian card to HDR Y = 0.18. */
export const REFERENCE_EXPOSURE = Math.PI / 1000;

/**
 * The physical scene's one exposure path. A 1000-lux key is the reference
 * calibration; brighter or dimmer scenes adapt from their horizontal key
 * illuminance instead of clipping or crushing the rendered world.
 */
export function physicalExposureForKeyIlluminance(keyIlluminanceLux: number): number {
  return Math.PI / Math.max(keyIlluminanceLux, 1);
}

export type LinearRGB = readonly [number, number, number];

/**
 * A Lambertian surface has luminance L = Eρ/π. Applying the pinned renderer
 * exposure yields the linear HDR value the tone mapper receives.
 */
export function lambertianHdrLuminance(illuminanceLux: number, reflectance: number): number {
  return REFERENCE_EXPOSURE * ((illuminanceLux * reflectance) / Math.PI);
}

function matrix(columns: readonly LinearRGB[], value: LinearRGB): [number, number, number] {
  return [
    columns[0][0] * value[0] + columns[1][0] * value[1] + columns[2][0] * value[2],
    columns[0][1] * value[0] + columns[1][1] * value[1] + columns[2][1] * value[2],
    columns[0][2] * value[0] + columns[1][2] * value[1] + columns[2][2] * value[2],
  ];
}

const SRGB_TO_REC2020: readonly LinearRGB[] = [
  [0.6274, 0.0691, 0.0164], [0.3293, 0.9195, 0.088], [0.0433, 0.0113, 0.8956],
];
const REC2020_TO_SRGB: readonly LinearRGB[] = [
  [1.6605, -0.1246, -0.0182], [-0.5876, 1.1329, -0.1006], [-0.0728, -0.0083, 1.1187],
];
const AGX_INSET: readonly LinearRGB[] = [
  [0.856627153315983, 0.137318972929847, 0.11189821299995],
  [0.0951212405381588, 0.761241990602591, 0.0767994186031903],
  [0.0482516061458583, 0.101439036467562, 0.811302368396859],
];
const AGX_OUTSET: readonly LinearRGB[] = [
  [1.1271005818144368, -0.1413297634984383, -0.14132976349843826],
  [-0.11060664309660323, 1.157823702216272, -0.11060664309660294],
  [-0.016493938717834573, -0.016493938717834257, 1.2519364065950405],
];

/** CPU reference of the AgX implementation pinned by this Three release. */
export function agxToneMap(color: LinearRGB): [number, number, number] {
  let v = matrix(SRGB_TO_REC2020, color);
  v = matrix(AGX_INSET, v);
  const min = -12.47393, range = 4.026069 - min;
  v = v.map((x) => Math.min(1, Math.max(0, (Math.log2(Math.max(x, 1e-10)) - min) / range))) as [number, number, number];
  v = v.map((x) => {
    const x2 = x * x, x4 = x2 * x2;
    return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
  }) as [number, number, number];
  v = matrix(AGX_OUTSET, v).map((x) => Math.pow(Math.max(0, x), 2.2)) as [number, number, number];
  return matrix(REC2020_TO_SRGB, v).map((x) => Math.min(1, Math.max(0, x))) as [number, number, number];
}

export function linearToSrgbCode(value: number): number {
  const encoded = value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055;
  return Math.round(Math.min(1, Math.max(0, encoded)) * 255);
}
