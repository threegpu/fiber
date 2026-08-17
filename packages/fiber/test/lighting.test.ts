import { strictEqual, ok } from "node:assert";
import { agxToneMap, lambertianHdrLuminance, linearToSrgbCode, physicalExposureForKeyIlluminance, REFERENCE_EXPOSURE } from "../src/lighting";
import { configureColorPipeline } from "../src/make-renderer";

let failed = 0;
function check(label: string, pass: boolean, detail = "") {
  console.log(`${pass ? "PASS" : "FAIL"}  ${label}${pass || !detail ? "" : ` — ${detail}`}`);
  if (!pass) failed++;
}

const reference = lambertianHdrLuminance(1000, 0.18);
check("reference exposure is pi / 1000", Math.abs(REFERENCE_EXPOSURE - Math.PI / 1000) < 1e-15);
const adaptedReferenceExposure = physicalExposureForKeyIlluminance(1000);
check("physical key 1000 lux reproduces the pi / 1000 calibration exactly", adaptedReferenceExposure === REFERENCE_EXPOSURE);
check("D65 1000 lux on an 18% Lambertian card yields HDR Y = 0.18", Math.abs(reference - 0.18) < 1e-12, String(reference));
const adaptedReference = adaptedReferenceExposure * ((1000 * 0.18) / Math.PI);
check("adapted 1000-lux card maps to the pinned SDR pixel", linearToSrgbCode(agxToneMap([adaptedReference, adaptedReference, adaptedReference])[0]) === 128);

const agx = agxToneMap([reference, reference, reference]);
const code = linearToSrgbCode(agx[0]);
check("neutral AgX output stays neutral", Math.abs(agx[0] - agx[1]) < 1e-4 && Math.abs(agx[1] - agx[2]) < 1e-4, JSON.stringify(agx));
check("reference card maps to the pinned SDR pixel", code === 128, `${code} != 128`);
ok(agx.every((value) => Number.isFinite(value) && value >= 0 && value <= 1));

// Exposure belongs to the SCENE's lighting model, not to the renderer. The pin
// is only correct once light is authored in lux; applied to a unit-scale scene
// it crushes everything to black. This caught it on an iPhone: /play drew a
// live HUD over a black canvas that should have cleared to #bcd6e8.
const pipeline = (flat: boolean, physical: boolean | number) => {
  const renderer = { outputColorSpace: "", toneMapping: -1, toneMappingExposure: -1 };
  configureColorPipeline(renderer, flat, physical);
  return renderer;
};
check("a scene is not physical by default, so exposure stays 1",
  pipeline(false, false).toneMappingExposure === 1,
  String(pipeline(false, false).toneMappingExposure));
check("a physical scene gets the lux exposure pin",
  pipeline(false, true).toneMappingExposure === REFERENCE_EXPOSURE);
check("a physical scene may pass its model-derived exposure through the same seam",
  pipeline(false, adaptedReferenceExposure).toneMappingExposure === adaptedReferenceExposure);
check("flat stays exposure 1 even when physical is asked for",
  pipeline(true, true).toneMappingExposure === 1);

// The numbers that make the default matter: a legacy mid-grey under the
// unit-scale directional light every pre-physical-v1 scene authors.
const legacy = 0.5 * 2.2;
const atOne = linearToSrgbCode(agxToneMap([legacy, legacy, legacy])[0]);
const atPin = linearToSrgbCode(
  agxToneMap([legacy * REFERENCE_EXPOSURE, legacy * REFERENCE_EXPOSURE, legacy * REFERENCE_EXPOSURE])[0],
);
check("a legacy mid-grey is visible at exposure 1", atOne > 128, `${atOne}`);
check("the same grey is black under the pin — why it is opt-in", atPin < 8, `${atPin}`);

strictEqual(failed, 0, `${failed} lighting checks failed`);
console.log("lighting reference gate: OK");
