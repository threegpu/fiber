import * as THREE from "three";
import { WebGPURenderer } from "three/webgpu";
import { bladeClump, crossQuads, foliageMaterial } from "../src/scatter";
import { createWindBus } from "../src/wind";
import { bakePlanetCubeField, flatCubeSphereMesh, type PlanetSpec } from "../src/planet";
import { createPlanetGpuResources } from "../src/planet-gpu";

declare global {
  interface Window {
    webgpuFoliageResult?: {
      ok: boolean;
      capacity?: number;
      planet?: boolean;
      error?: string;
    };
  }
}

void (async () => {
  try {
    if (!navigator.gpu) throw new Error("WebGPU unavailable in Chrome");
    const canvas = document.querySelector("canvas") as HTMLCanvasElement;
    const renderer = new WebGPURenderer({ canvas, antialias: false });
    renderer.setSize(64, 64, false);
    await renderer.init();
    if ((renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend !== true) {
      throw new Error("WebGPURenderer fell back instead of using WebGPU");
    }

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 20);
    camera.position.set(0, 1, 3);
    camera.lookAt(0, 0.7, 0);
    const sun = new THREE.DirectionalLight(0xffffff, 2);
    sun.position.set(2, 3, 2);
    scene.add(sun, new THREE.AmbientLight(0xffffff, 0.2));

    // This capacity is 768 KiB of matrices, far beyond WebGPU's 64 KiB
    // minimum uniform-binding limit. Draw one instance so the gate tests the
    // production binding shape without paying to shade twelve thousand plants.
    const capacity = 12_000;
    const wind = createWindBus();
    const grass = new THREE.InstancedMesh(
      bladeClump(1.2, 0x12345678, 6),
      foliageMaterial({ wind, vertexColors: true, glaucousness: 0.8, veining: 1 }),
      capacity,
    );
    grass.setMatrixAt(0, new THREE.Matrix4());
    grass.instanceMatrix.needsUpdate = true;
    grass.count = 1;
    scene.add(grass);

    const canopy = new THREE.InstancedMesh(
      crossQuads(1.6, 1.6, 3),
      foliageMaterial({ wind, canopyBias: 0.65, canopyHeight: 0.8 }),
      capacity,
    );
    canopy.setMatrixAt(0, new THREE.Matrix4().makeTranslation(1.2, 0, 0));
    canopy.instanceMatrix.needsUpdate = true;
    canopy.count = 1;
    scene.add(canopy);

    // Compile and draw the production vertex-stage cube fetches too. This is
    // the gate A0 needed but source and node-shape fixtures cannot supply.
    const planetSpec: PlanetSpec = {
      amplitude: 0.08,
      scale: 1.6,
      octaves: 3,
      ridged: true,
      radius: 0.5,
      seed: 3,
      water: 0.4,
    };
    const planetField = bakePlanetCubeField(planetSpec, 2, () => [0.2, 0.5, 0.8]);
    const planetResources = createPlanetGpuResources(planetField);
    const planetMesh = flatCubeSphereMesh(planetSpec.radius, 1);
    const planetGeometry = new THREE.BufferGeometry();
    planetGeometry.setAttribute("position", new THREE.BufferAttribute(planetMesh.positions, 3));
    planetGeometry.setAttribute("normal", new THREE.BufferAttribute(planetMesh.normals, 3));
    planetGeometry.setIndex(new THREE.BufferAttribute(planetMesh.index, 1));
    const planet = new THREE.Mesh(planetGeometry, planetResources.material);
    planet.position.set(-1.2, 0.7, 0);
    scene.add(planet);

    await renderer.compileAsync(scene, camera);
    await renderer.renderAsync(scene, camera);
    planetGeometry.dispose();
    planetResources.dispose();
    window.webgpuFoliageResult = { ok: true, capacity, planet: true };
  } catch (error) {
    window.webgpuFoliageResult = {
      ok: false,
      error: error instanceof Error ? error.stack ?? error.message : String(error),
    };
  }
})();
