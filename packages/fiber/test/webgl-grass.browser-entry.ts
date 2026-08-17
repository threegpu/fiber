import * as THREE from "three";
import {
  bladeClump,
  CANOPY_BIAS_UNIFORM_KEY,
  crossQuads,
  foliageMaterial,
  VEINING_UNIFORM_KEY,
} from "../src/scatter";

declare global {
  interface Window {
    webglGrassResult?: {
      ok: boolean;
      programs?: number;
      drawnPixels?: number;
      textureChangedPixels?: number;
      grassInstanceMismatchPixels?: number;
      canopyDrawnPixels?: number;
      canopyChangedPixels?: number;
      singleLightDelta?: number;
      dualLightDelta?: number;
      canopyInstanceMismatchPixels?: number;
      cacheKey?: string;
      error?: string;
    };
  }
}

try {
  const canvas = document.querySelector("canvas") as HTMLCanvasElement;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
  renderer.setSize(256, 256, false);
  const framePosition = new THREE.Vector3(1, -0.2, 0.3);
  const frameRotation = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(0.25, 0.55, -0.2),
  );
  const frame = new THREE.Matrix4().compose(
    framePosition,
    frameRotation,
    new THREE.Vector3(1.35, 1.35, 1.35),
  );
  const transformPoint = (point: THREE.Vector3) => point.clone().applyMatrix4(frame);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x101820);
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 20);
  camera.position.set(0, 0.7, 3);
  camera.lookAt(0, 0.5, 0);
  const sun = new THREE.DirectionalLight(0xffffff, 2);
  sun.position.set(2, 3, 2);
  sun.target.position.set(0, 0.5, 0);
  const fill = new THREE.DirectionalLight(0x88aaff, 0.35);
  fill.position.set(-2, 1, 1);
  fill.target.position.set(0, 0.5, 0);
  scene.add(sun, sun.target, fill, fill.target, new THREE.AmbientLight(0x334455, 0.3));

  const geometry = bladeClump(1.2, 0x12345678, 6);
  const material = foliageMaterial({
    color: "#527f3d",
    vertexColors: true,
    glaucousness: 0.8,
    veining: 0,
  }) as THREE.MeshStandardMaterial;
  const grassMesh = new THREE.InstancedMesh(geometry, material, 1);
  grassMesh.setMatrixAt(0, new THREE.Matrix4());
  grassMesh.instanceMatrix.needsUpdate = true;
  scene.add(grassMesh);

  renderer.compile(scene, camera);
  const gl = renderer.getContext();
  const smoothPixels = new Uint8Array(256 * 256 * 4);
  renderer.render(scene, camera);
  gl.readPixels(0, 0, 256, 256, gl.RGBA, gl.UNSIGNED_BYTE, smoothPixels);

  const veiningUniform = material.userData[VEINING_UNIFORM_KEY] as { value: number };
  veiningUniform.value = 1;
  const texturedPixels = new Uint8Array(256 * 256 * 4);
  renderer.render(scene, camera);
  gl.readPixels(0, 0, 256, 256, gl.RGBA, gl.UNSIGNED_BYTE, texturedPixels);

  // SphereScatter rotates and scales every plant. Moving the instance, camera,
  // and lights through the same frame must preserve its image only when the
  // normal bias follows the instance's local up rather than global Y.
  grassMesh.setMatrixAt(0, frame);
  grassMesh.instanceMatrix.needsUpdate = true;
  camera.position.copy(transformPoint(new THREE.Vector3(0, 0.7, 3)));
  camera.up.set(0, 1, 0).applyQuaternion(frameRotation).normalize();
  camera.lookAt(transformPoint(new THREE.Vector3(0, 0.5, 0)));
  sun.position.copy(transformPoint(new THREE.Vector3(2, 3, 2)));
  sun.target.position.copy(transformPoint(new THREE.Vector3(0, 0.5, 0)));
  fill.position.copy(transformPoint(new THREE.Vector3(-2, 1, 1)));
  fill.target.position.copy(transformPoint(new THREE.Vector3(0, 0.5, 0)));
  const transformedGrassPixels = new Uint8Array(256 * 256 * 4);
  renderer.render(scene, camera);
  gl.readPixels(0, 0, 256, 256, gl.RGBA, gl.UNSIGNED_BYTE, transformedGrassPixels);

  grassMesh.setMatrixAt(0, new THREE.Matrix4());
  grassMesh.instanceMatrix.needsUpdate = true;
  camera.position.set(0, 0.7, 3);
  camera.up.set(0, 1, 0);
  camera.lookAt(0, 0.5, 0);
  sun.position.set(2, 3, 2);
  sun.target.position.set(0, 0.5, 0);
  fill.position.set(-2, 1, 1);
  fill.target.position.set(0, 0.5, 0);

  let drawnPixels = 0;
  let textureChangedPixels = 0;
  let grassInstanceMismatchPixels = 0;
  for (let offset = 0; offset < texturedPixels.length; offset += 4) {
    if (
      texturedPixels[offset] !== 16 ||
      texturedPixels[offset + 1] !== 24 ||
      texturedPixels[offset + 2] !== 32
    ) {
      drawnPixels++;
    }
    if (
      texturedPixels[offset] !== smoothPixels[offset] ||
      texturedPixels[offset + 1] !== smoothPixels[offset + 1] ||
      texturedPixels[offset + 2] !== smoothPixels[offset + 2]
    ) textureChangedPixels++;
    if (
      texturedPixels[offset] !== transformedGrassPixels[offset] ||
      texturedPixels[offset + 1] !== transformedGrassPixels[offset + 1] ||
      texturedPixels[offset + 2] !== transformedGrassPixels[offset + 2]
    ) grassInstanceMismatchPixels++;
  }

  // Two identical backlights must make a larger aFlex-only translucency delta
  // than either light alone. Three's stock lighting cannot observe aFlex, so
  // this proves the custom loop runs both directional-light array entries.
  sun.color.set(0xffffff);
  sun.position.set(0, 0.7, -3);
  fill.color.set(0xffffff);
  fill.position.set(0, 0.7, -3);
  const flex = geometry.getAttribute("aFlex") as THREE.BufferAttribute;
  const savedFlex = Array.from({ length: flex.count }, (_, index) => flex.getX(index));
  const renderFlex = (value: number) => {
    for (let index = 0; index < flex.count; index++) flex.setX(index, value);
    flex.needsUpdate = true;
    const pixels = new Uint8Array(256 * 256 * 4);
    renderer.render(scene, camera);
    gl.readPixels(0, 0, 256, 256, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return pixels;
  };
  const pixelDelta = (a: Uint8Array, b: Uint8Array) => {
    let delta = 0;
    for (let offset = 0; offset < a.length; offset += 4) {
      delta += Math.abs(a[offset] - b[offset]);
      delta += Math.abs(a[offset + 1] - b[offset + 1]);
      delta += Math.abs(a[offset + 2] - b[offset + 2]);
    }
    return delta;
  };
  const measureLightDelta = (sunIntensity: number, fillIntensity: number) => {
    sun.intensity = sunIntensity;
    fill.intensity = fillIntensity;
    return pixelDelta(renderFlex(0), renderFlex(1));
  };
  const singleLightDelta = Math.max(measureLightDelta(0.75, 0), measureLightDelta(0, 0.75));
  const dualLightDelta = measureLightDelta(0.75, 0.75);
  for (let index = 0; index < flex.count; index++) flex.setX(index, savedFlex[index]);
  flex.needsUpdate = true;

  const canopyScene = new THREE.Scene();
  canopyScene.background = scene.background;
  const canopySun = new THREE.DirectionalLight(0xffffff, 2);
  canopySun.position.set(2, 3, 2);
  canopySun.target.position.set(0, 0.8, 0);
  const canopyFill = new THREE.DirectionalLight(0x88aaff, 0.35);
  canopyFill.position.set(-2, 1, 1);
  canopyFill.target.position.set(0, 0.8, 0);
  canopyScene.add(
    canopySun,
    canopySun.target,
    canopyFill,
    canopyFill.target,
    new THREE.AmbientLight(0x334455, 0.3),
  );
  const canopyGeometry = crossQuads(1.6, 1.6, 3);
  const canopyMaterial = foliageMaterial({
    color: "#397044",
    alphaTest: 0,
    canopyBias: 0.65,
    canopyHeight: 0.8,
  }) as THREE.MeshStandardMaterial;
  const canopyMesh = new THREE.InstancedMesh(canopyGeometry, canopyMaterial, 1);
  canopyMesh.setMatrixAt(0, new THREE.Matrix4());
  canopyMesh.instanceMatrix.needsUpdate = true;
  canopyScene.add(canopyMesh);

  camera.position.set(0, 0.8, 3);
  camera.lookAt(0, 0.8, 0);
  renderer.compile(canopyScene, camera);
  const biasUniform = canopyMaterial.userData[CANOPY_BIAS_UNIFORM_KEY] as { value: number };
  biasUniform.value = 0;
  const flatCanopyPixels = new Uint8Array(256 * 256 * 4);
  renderer.render(canopyScene, camera);
  gl.readPixels(0, 0, 256, 256, gl.RGBA, gl.UNSIGNED_BYTE, flatCanopyPixels);

  biasUniform.value = 0.65;
  const roundedCanopyPixels = new Uint8Array(256 * 256 * 4);
  renderer.render(canopyScene, camera);
  gl.readPixels(0, 0, 256, 256, gl.RGBA, gl.UNSIGNED_BYTE, roundedCanopyPixels);

  // Apply the same translated, rotated, uniformly-scaled frame to the instance,
  // camera, and lights. The image stays identical only if the crown center uses
  // the full instance matrix, matching SphereScatter's production transforms.
  const cameraTarget = transformPoint(new THREE.Vector3(0, 0.8, 0));
  canopyMesh.setMatrixAt(0, frame);
  canopyMesh.instanceMatrix.needsUpdate = true;
  camera.position.copy(transformPoint(new THREE.Vector3(0, 0.8, 3)));
  camera.up.set(0, 1, 0).applyQuaternion(frameRotation).normalize();
  camera.lookAt(cameraTarget);
  canopySun.position.copy(transformPoint(new THREE.Vector3(2, 3, 2)));
  canopySun.target.position.copy(transformPoint(new THREE.Vector3(0, 0.8, 0)));
  canopyFill.position.copy(transformPoint(new THREE.Vector3(-2, 1, 1)));
  canopyFill.target.position.copy(transformPoint(new THREE.Vector3(0, 0.8, 0)));
  const transformedCanopyPixels = new Uint8Array(256 * 256 * 4);
  renderer.render(canopyScene, camera);
  gl.readPixels(0, 0, 256, 256, gl.RGBA, gl.UNSIGNED_BYTE, transformedCanopyPixels);

  let canopyDrawnPixels = 0;
  let canopyChangedPixels = 0;
  let canopyInstanceMismatchPixels = 0;
  for (let offset = 0; offset < roundedCanopyPixels.length; offset += 4) {
    if (
      roundedCanopyPixels[offset] !== 16 ||
      roundedCanopyPixels[offset + 1] !== 24 ||
      roundedCanopyPixels[offset + 2] !== 32
    ) canopyDrawnPixels++;
    if (
      roundedCanopyPixels[offset] !== flatCanopyPixels[offset] ||
      roundedCanopyPixels[offset + 1] !== flatCanopyPixels[offset + 1] ||
      roundedCanopyPixels[offset + 2] !== flatCanopyPixels[offset + 2]
    ) canopyChangedPixels++;
    if (
      roundedCanopyPixels[offset] !== transformedCanopyPixels[offset] ||
      roundedCanopyPixels[offset + 1] !== transformedCanopyPixels[offset + 1] ||
      roundedCanopyPixels[offset + 2] !== transformedCanopyPixels[offset + 2]
    ) canopyInstanceMismatchPixels++;
  }

  window.webglGrassResult = {
    ok: gl.getError() === gl.NO_ERROR && drawnPixels > 0 && textureChangedPixels > 0 &&
      grassInstanceMismatchPixels === 0 &&
      singleLightDelta > 0 && dualLightDelta > singleLightDelta * 1.25 &&
      canopyDrawnPixels > 0 && canopyChangedPixels > 0 &&
      canopyInstanceMismatchPixels === 0,
    programs: renderer.info.programs?.length ?? 0,
    drawnPixels,
    textureChangedPixels,
    grassInstanceMismatchPixels,
    canopyDrawnPixels,
    canopyChangedPixels,
    singleLightDelta,
    dualLightDelta,
    canopyInstanceMismatchPixels,
    cacheKey: material.customProgramCacheKey(),
  };
} catch (error) {
  window.webglGrassResult = {
    ok: false,
    error: error instanceof Error ? error.stack ?? error.message : String(error),
  };
}
