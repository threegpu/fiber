import "./polyfills";

import { useLayoutEffect, useMemo } from "react";
import { useThree } from "@react-three/fiber";
// SkyMesh is the TSL/WebGPU Preetham sky (the ShaderMaterial `Sky` is
// WebGL-only). r185's version also ships procedural clouds and a
// showSunDisc toggle, which the environment bake below relies on.
import { SkyMesh } from "three/addons/objects/SkyMesh.js";
import { PMREMGenerator, Scene } from "three/webgpu";

/** Props for the `<Sky>` component. */
export interface SkyProps {
  /**
   * Direction of the sun (magnitude is ignored; the shader normalizes).
   * Pass the same vector as your directionalLight position so the visible
   * sun, the IBL, and the shadows all agree.
   */
  sunPosition?: [number, number, number];
  /** Haze/dust. Higher = milkier sky, stronger sun halo. */
  turbidity?: number;
  /** Blue-scatter strength. Higher = deeper blue, redder sunsets. */
  rayleigh?: number;
  mieCoefficient?: number;
  mieDirectionalG?: number;
  /** Render the solar disc itself (the sky glow stays either way). */
  sunDisc?: boolean;
  /** Cloud amount, 0 (clear) to 1 (overcast). */
  cloudCoverage?: number;
  /** Cloud opacity where covered. */
  cloudDensity?: number;
  cloudScale?: number;
  cloudSpeed?: number;
  cloudElevation?: number;
  /**
   * PMREM the sky into scene.environment so it lights the scene (IBL), not
   * just backs it. Re-bakes when the sun or atmosphere changes.
   */
  environment?: boolean;
  /** Sky dome scale. Only needs to keep the camera inside the box. */
  distance?: number;
}

/**
 * Procedural sky + sun for a Canvas scene, drei-`<Sky>`-shaped. Unlike an HDR
 * `<Environment>`, the sun is parametric — so it can move (day/night) and can
 * be aligned with a shadow-casting directionalLight.
 *
 *   const SUN: [number, number, number] = [40, 60, 25];
 *   <Sky sunPosition={SUN} />
 *   <directionalLight castShadow position={SUN} />
 *
 * The mesh renders at the far plane as the backdrop (no scene.backgroundNode
 * needed). With `environment` (default), the sky is also convolved into
 * scene.environment via PMREMGenerator.fromScene — the reparent-bake-restore
 * pattern from three's ocean example. The sun disc and clouds are hidden for
 * the bake: the disc leaves PMREM artifacts (per the SkyMesh docs), and
 * clouds animate, which would freeze one arbitrary frame into static IBL.
 */
export function Sky({
  sunPosition = [100, 60, 100],
  turbidity = 2,
  rayleigh = 1,
  mieCoefficient = 0.005,
  mieDirectionalG = 0.8,
  sunDisc = true,
  cloudCoverage = 0.4,
  cloudDensity = 0.4,
  cloudScale = 0.0002,
  cloudSpeed = 0.0001,
  cloudElevation = 0.5,
  environment = true,
  distance = 45000,
}: SkyProps) {
  const gl = useThree((state) => state.gl);
  const scene = useThree((state) => state.scene);

  const sky = useMemo(() => {
    const mesh = new SkyMesh();
    // The vertex shader pins the box to the far plane, so bounding-sphere
    // culling math is meaningless for it.
    mesh.frustumCulled = false;
    return mesh;
  }, []);

  useLayoutEffect(() => {
    sky.scale.setScalar(distance);
    sky.sunPosition.value.set(...sunPosition);
    sky.turbidity.value = turbidity;
    sky.rayleigh.value = rayleigh;
    sky.mieCoefficient.value = mieCoefficient;
    sky.mieDirectionalG.value = mieDirectionalG;
    sky.showSunDisc.value = sunDisc ? 1 : 0;
    sky.cloudCoverage.value = cloudCoverage;
    sky.cloudDensity.value = cloudDensity;
    sky.cloudScale.value = cloudScale;
    sky.cloudSpeed.value = cloudSpeed;
    sky.cloudElevation.value = cloudElevation;
  }, [
    sky,
    distance,
    turbidity,
    rayleigh,
    mieCoefficient,
    mieDirectionalG,
    sunDisc,
    cloudCoverage,
    cloudDensity,
    cloudScale,
    cloudSpeed,
    cloudElevation,
    ...sunPosition,
  ]);

  // Bake the sky into scene.environment. Runs after the uniform effect above
  // (same component, declaration order), so the bake sees current props.
  useLayoutEffect(() => {
    if (!environment) return;

    const disc = sky.showSunDisc.value;
    const coverage = sky.cloudCoverage.value;
    sky.showSunDisc.value = 0;
    sky.cloudCoverage.value = 0;

    const parent = sky.parent;
    const scratch = new Scene();
    scratch.add(sky);
    const pmrem = new PMREMGenerator(gl as never);
    const target = pmrem.fromScene(scratch);
    pmrem.dispose();
    if (parent) parent.add(sky);

    sky.showSunDisc.value = disc;
    sky.cloudCoverage.value = coverage;

    const prevEnvironment = scene.environment;
    scene.environment = target.texture;
    return () => {
      scene.environment = prevEnvironment;
      target.dispose();
    };
  }, [
    environment,
    gl,
    scene,
    sky,
    turbidity,
    rayleigh,
    mieCoefficient,
    mieDirectionalG,
    ...sunPosition,
  ]);

  return <primitive object={sky} />;
}
