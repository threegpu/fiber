// Grass shading fixture. This is a structural gate for the TSL and WebGL
// paths; rendered behaviour is checked in the browser because lighting nodes do
// not have a meaningful CPU evaluator. Phase 1b mutant, applied for real:
// replacing `uniform(veining)` with `uniform(0)` makes the non-zero seam fail.

import {
  bladeClump,
  CANOPY_BIAS_UNIFORM_KEY,
  CANOPY_HEIGHT_UNIFORM_KEY,
  foliageMaterial,
  GLAUCOUSNESS_UNIFORM_KEY,
  VEINING_UNIFORM_KEY,
} from "../src/scatter";
import { createWindBus } from "../src/wind";

let failed = 0;
function check(label: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok || !detail ? "" : ` — ${detail}`}`);
  if (!ok) failed++;
}

function nodeGraphHas(
  root: unknown,
  predicate: (value: Record<string, unknown>) => boolean,
  seen = new Set<unknown>(),
): boolean {
  if (!root || typeof root !== "object" || seen.has(root)) return false;
  seen.add(root);
  const value = root as Record<string, unknown>;
  if (predicate(value)) return true;
  return Object.values(value).some((child) => nodeGraphHas(child, predicate, seen));
}

const wind = createWindBus();
const grass = foliageMaterial({ wind, vertexColors: true });
const silverGrass = foliageMaterial({ wind, vertexColors: true, glaucousness: 0.8 });
const veinedGrass = foliageMaterial({ wind, vertexColors: true, veining: 0.75 });
const canopy = foliageMaterial({ wind });
const roundedCanopy = foliageMaterial({ wind, canopyBias: 0.65, canopyHeight: 4.2 });
const stillGrass = foliageMaterial({
  vertexColors: true,
  glaucousness: 0.8,
  veining: 0.75,
});
const defaultStillGrass = foliageMaterial({ vertexColors: true });
const stillCanopy = foliageMaterial({ glaucousness: 0.8 });
const stillRoundedCanopy = foliageMaterial({ canopyBias: 0.65, canopyHeight: 4.2 });
const blade = bladeClump(1, 0x12345678);

const grassNode = grass as typeof grass & {
  isMeshStandardNodeMaterial?: boolean;
  normalNode?: unknown;
  positionNode?: unknown;
  colorNode?: unknown;
  setupLightingModel?: () => unknown;
};
const lightingModel = grassNode.setupLightingModel?.() as
  | { constructor: { name: string }; swayFactor?: { isVaryingNode?: boolean; name?: string } }
  | undefined;
const silverUniform = silverGrass.userData[GLAUCOUSNESS_UNIFORM_KEY] as
  | { value?: unknown; name?: unknown }
  | undefined;
const defaultUniform = grass.userData[GLAUCOUSNESS_UNIFORM_KEY] as
  | { value?: unknown; name?: unknown }
  | undefined;
const defaultVeiningUniform = grass.userData[VEINING_UNIFORM_KEY] as
  | { value?: unknown; name?: unknown }
  | undefined;
const liveVeiningUniform = veinedGrass.userData[VEINING_UNIFORM_KEY] as
  | { value?: unknown; name?: unknown }
  | undefined;
const stillUniform = stillGrass.userData[GLAUCOUSNESS_UNIFORM_KEY] as
  | { value?: unknown }
  | undefined;
const stillVeiningUniform = stillGrass.userData[VEINING_UNIFORM_KEY] as
  | { value?: unknown }
  | undefined;
const defaultStillVeiningUniform = defaultStillGrass.userData[VEINING_UNIFORM_KEY] as
  | { value?: unknown }
  | undefined;
const stillCanopyBiasUniform = stillRoundedCanopy.userData[CANOPY_BIAS_UNIFORM_KEY] as
  | { value?: unknown }
  | undefined;
const stillCanopyHeightUniform = stillRoundedCanopy.userData[CANOPY_HEIGHT_UNIFORM_KEY] as
  | { value?: unknown }
  | undefined;
const webglShader = {
  uniforms: {} as Record<string, unknown>,
  vertexShader: "#include <common>\n#include <begin_vertex>",
  fragmentShader: [
    "#include <common>",
    "#include <color_fragment>",
    "#include <normal_fragment_begin>",
    "#include <lights_fragment_end>",
  ].join("\n"),
};
(stillGrass.onBeforeCompile as (shader: typeof webglShader) => void)(webglShader);
const webglCanopyShader = {
  uniforms: {} as Record<string, unknown>,
  vertexShader: "#include <common>\n#include <begin_vertex>",
  fragmentShader: "#include <common>\n#include <normal_fragment_begin>",
};
(stillRoundedCanopy.onBeforeCompile as (shader: typeof webglCanopyShader) => void)(
  webglCanopyShader,
);

check("wind-driven grass stays on MeshStandardNodeMaterial",
  grassNode.isMeshStandardNodeMaterial === true);
check("grass keeps wind displacement and adds a fragment normal override",
  !!grassNode.positionNode && !!grassNode.normalNode);
check("TSL grass biases toward each instance's local up",
  nodeGraphHas(
    grassNode.normalNode,
    (node) => node.isVaryingNode === true && node.name === "vGrassUpView",
  ));
check("grass installs one custom physical lighting model",
  lightingModel?.constructor.name === "GrassLightingModel");
check("aFlex crosses into the fragment stage through one named varying",
  lightingModel?.swayFactor?.isVaryingNode === true &&
    lightingModel.swayFactor.name === "vSwayFactor");
check("glaucousness is a named live uniform with an inert default",
  defaultUniform?.name === "uGlaucousness" && defaultUniform.value === 0);
check("glaucousness 0.8 reaches that same uniform seam",
  silverUniform?.name === "uGlaucousness" && silverUniform.value === 0.8);
check("veining is a named live uniform with an inert default",
  defaultVeiningUniform?.name === "uVeining" && defaultVeiningUniform.value === 0);
check("veining 0.75 reaches that same uniform seam",
  liveVeiningUniform?.name === "uVeining" && liveVeiningUniform.value === 0.75 &&
    !!(veinedGrass as typeof grassNode).colorNode);
check("grass installs one procedural color graph",
  !!grassNode.colorNode);
const bladeU = blade.attributes.aBladeU;
check("every blade vertex carries its left-to-right width coordinate",
  bladeU?.count === blade.attributes.position.count &&
    Array.from({ length: bladeU.count }, (_, vertex) => bladeU.getX(vertex))
      .every((value, vertex) => value === vertex % 2));
check("canopy bias installs a fragment normal override",
  !!(roundedCanopy as { normalNode?: unknown }).normalNode);
check("TSL canopy clamps its live bias to the WebGL blend range",
  nodeGraphHas(
    (roundedCanopy as { normalNode?: unknown }).normalNode,
    (node) => node.method === "clamp" &&
      node.aNode === roundedCanopy.userData[CANOPY_BIAS_UNIFORM_KEY] &&
      (node.bNode as { value?: unknown } | undefined)?.value === 0 &&
      (node.cNode as { value?: unknown } | undefined)?.value === 1,
  ));
check("TSL canopy publishes both live uniform seams",
  roundedCanopy.userData[CANOPY_BIAS_UNIFORM_KEY]?.name === "uCanopyBias" &&
    roundedCanopy.userData[CANOPY_BIAS_UNIFORM_KEY]?.value === 0.65 &&
    roundedCanopy.userData[CANOPY_HEIGHT_UNIFORM_KEY]?.name === "uCanopyHeight" &&
    roundedCanopy.userData[CANOPY_HEIGHT_UNIFORM_KEY]?.value === 4.2);
check("canopy bias defaults to an exact no-op",
  !(canopy as { normalNode?: unknown }).normalNode);
check("unbiased tree foliage does not receive the grass lighting or texture path",
  !(canopy as { colorNode?: unknown }).colorNode &&
    canopy.userData[GLAUCOUSNESS_UNIFORM_KEY] === undefined &&
    canopy.userData[VEINING_UNIFORM_KEY] === undefined);
check("grass keeps its distinct Phase 1 normal, lighting, and texture path",
  !!grassNode.normalNode &&
    grassNode.normalNode !== (roundedCanopy as { normalNode?: unknown }).normalNode &&
    !!grassNode.colorNode &&
    lightingModel?.constructor.name === "GrassLightingModel");
check("windless grass stays on MeshStandardMaterial",
  stillGrass.type === "MeshStandardMaterial" &&
    !(stillGrass as { isMeshStandardNodeMaterial?: boolean }).isMeshStandardNodeMaterial);
check("WebGL grass carries aFlex through one named varying",
  webglShader.vertexShader.includes("attribute float aFlex;") &&
    webglShader.vertexShader.includes("varying float vSwayFactor;") &&
    webglShader.vertexShader.includes("vSwayFactor = aFlex;") &&
    webglShader.fragmentShader.includes("varying float vSwayFactor;"));
check("WebGL grass carries aBladeU through one named varying",
  webglShader.vertexShader.includes("attribute float aBladeU;") &&
    webglShader.vertexShader.includes("varying float vBladeU;") &&
    webglShader.vertexShader.includes("vBladeU = aBladeU;") &&
    webglShader.fragmentShader.includes("varying float vBladeU;"));
check("WebGL grass carries instance-local up into the fragment stage",
  webglShader.vertexShader.includes("instanceMatrix * rntfGrassUp") &&
    webglShader.vertexShader.includes("modelViewMatrix * rntfGrassUp") &&
    webglShader.vertexShader.includes("varying vec3 vGrassUpView;") &&
    webglShader.fragmentShader.includes("varying vec3 vGrassUpView;") &&
    webglShader.fragmentShader.includes("mix(normalize(normal), vGrassUpView, 0.65)") &&
    !webglShader.fragmentShader.includes("viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)"));
check("WebGL blade texture runs after Three applies vertex colour",
  webglShader.fragmentShader.indexOf("#include <color_fragment>") <
    webglShader.fragmentShader.indexOf("float rntfAmount") &&
    webglShader.fragmentShader.includes("diffuseColor.rgb *= rntfStripe") &&
    webglShader.fragmentShader.includes("vec3(0.34, 0.27, 0.10)"));
check("WebGL blade texture uses the same bounded two-octave noise",
  webglShader.fragmentShader.match(/float rntfBladeNoise/g)?.length === 1 &&
    webglShader.fragmentShader.includes("0.25 * rntfBladeNoise(point * 2.0)") &&
    webglShader.fragmentShader.includes("if (rntfAmount > 0.0)"));
check("WebGL grass installs normal bias after Three's normal setup",
  webglShader.fragmentShader.indexOf("#include <normal_fragment_begin>") <
    webglShader.fragmentShader.indexOf("mix(normalize(normal), vGrassUpView") &&
    webglShader.fragmentShader.includes("mix(normalize(normal), vGrassUpView, 0.65)"));
check("WebGL grass installs one wrap and translucency lighting block",
  webglShader.fragmentShader.indexOf("#include <lights_fragment_end>") <
    webglShader.fragmentShader.indexOf("float rntfWrapDot") &&
    webglShader.fragmentShader.includes("rntfTranslucency * vSwayFactor") &&
    webglShader.fragmentShader.includes("rntfLightIndex < NUM_DIR_LIGHTS") &&
    webglShader.fragmentShader.includes("directionalLights[rntfLightIndex]") &&
    !webglShader.fragmentShader.includes("directionalLights[0]") &&
    webglShader.fragmentShader.match(/float rntfWrapDot/g)?.length === 1);
check("WebGL glaucousness reaches the compiled shader by live uniform identity",
  stillUniform?.value === 0.8 &&
    webglShader.uniforms.uGlaucousness === stillUniform &&
    webglShader.fragmentShader.includes("uniform float uGlaucousness;") &&
    webglShader.fragmentShader.includes("uGlaucousness * 0.04"));
check("WebGL veining reaches the compiled shader by live uniform identity",
  stillVeiningUniform?.value === 0.75 &&
    webglShader.uniforms.uVeining === stillVeiningUniform &&
    webglShader.fragmentShader.includes("uniform float uVeining;"));
check("WebGL veining has an exact inert default",
  defaultStillVeiningUniform?.value === 0);
check("WebGL grass owns a stable distinct program-cache key",
  stillGrass.customProgramCacheKey() === "rntf:foliage-grass:w2" &&
    stillGrass.customProgramCacheKey() === defaultStillGrass.customProgramCacheKey() &&
    stillGrass.customProgramCacheKey() !== stillCanopy.customProgramCacheKey());
check("WebGL canopy computes its instance-relative center in the vertex stage",
  webglCanopyShader.vertexShader.includes("uniform float uCanopyHeight;") &&
    webglCanopyShader.vertexShader.includes("instanceMatrix * rntfCanopyCenter") &&
    webglCanopyShader.vertexShader.includes("modelViewMatrix * rntfCanopyCenter"));
check("WebGL canopy applies its outward normal after Three's normal setup",
  webglCanopyShader.fragmentShader.indexOf("#include <normal_fragment_begin>") <
    webglCanopyShader.fragmentShader.indexOf("vec3 rntfCanopyOutward") &&
    webglCanopyShader.fragmentShader.includes("-vViewPosition - vCanopyCenterView") &&
    webglCanopyShader.fragmentShader.includes("clamp(uCanopyBias, 0.0, 1.0)"));
check("WebGL canopy uniforms stay live by identity",
  stillCanopyBiasUniform?.value === 0.65 &&
    stillCanopyHeightUniform?.value === 4.2 &&
    webglCanopyShader.uniforms.uCanopyBias === stillCanopyBiasUniform &&
    webglCanopyShader.uniforms.uCanopyHeight === stillCanopyHeightUniform);
check("WebGL canopy owns one stable program distinct from grass and stock foliage",
  stillRoundedCanopy.customProgramCacheKey() === "rntf:foliage-canopy:w3" &&
    stillRoundedCanopy.customProgramCacheKey() !== stillGrass.customProgramCacheKey() &&
    stillRoundedCanopy.customProgramCacheKey() !== stillCanopy.customProgramCacheKey());
check("non-grass windless foliage keeps Three's unchanged WebGL program",
  stillCanopy.userData[GLAUCOUSNESS_UNIFORM_KEY] === undefined &&
    stillCanopy.userData[VEINING_UNIFORM_KEY] === undefined &&
    stillCanopy.userData[CANOPY_BIAS_UNIFORM_KEY] === undefined &&
    !stillCanopy.onBeforeCompile.toString().includes("rntfUpView"));

blade.dispose();
for (const material of [
  grass,
  silverGrass,
  veinedGrass,
  canopy,
  roundedCanopy,
  stillGrass,
  defaultStillGrass,
  stillCanopy,
  stillRoundedCanopy,
]) material.dispose();
process.exit(failed === 0 ? 0 : 1);
