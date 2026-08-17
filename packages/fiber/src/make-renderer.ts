import * as THREE from "three/webgpu";
import type { RNCanvasContext } from "react-native-webgpu";

import type { CanvasShim } from "./canvas-shim";
import { setLastRenderer } from "./renderer-registry";
import { REFERENCE_EXPOSURE } from "./lighting";

/** Options for the default WebGPURenderer created by `<Canvas>`. */
export interface RendererOptions {
  antialias?: boolean;
}

type ColorPipelineRenderer = {
  outputColorSpace: string;
  toneMapping: number;
  toneMappingExposure: number;
};

/**
 * The one renderer-owned colour policy. R3F applies its defaults while it
 * configures a root, so Canvas calls this after that configuration completes.
 * `flat` is the explicit exception for unlit, exact-colour surfaces.
 *
 * `physical` opts the scene into its physical-lighting exposure. `true` keeps
 * the 1000-lux reference for existing callers; a number is the lighting
 * model's derived value. Exposure belongs to the scene's lighting model, NOT
 * to the renderer: a scene that authors unit-scale
 * intensities — every scene that predates `lightingModel: physical-v1` — needs
 * exposure 1 or AgX crushes it to black. Measured with the pinned CPU AgX
 * reference: a 0.5 grey under `<directionalLight intensity={2.2}>` lands on
 * sRGB 3,3,3 at pi/1000 and 205,205,205 at 1. Defaulting the pin on is what
 * turned every legacy scene black on device.
 */
export function configureColorPipeline(
  renderer: ColorPipelineRenderer,
  flat = false,
  physical: boolean | number = false,
): void {
  THREE.ColorManagement.workingColorSpace = THREE.LinearSRGBColorSpace;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = flat ? THREE.NoToneMapping : THREE.AgXToneMapping;
  renderer.toneMappingExposure = flat ? 1 : typeof physical === "number" ? physical : physical ? REFERENCE_EXPOSURE : 1;
}

/**
 * Create a fully initialized WebGPURenderer bound to a react-native-webgpu
 * context, with the RN-only present() call injected after every render.
 *
 * three r180+ throws if render() runs before the async backend init resolves,
 * so this must be awaited before R3F starts its frameloop — pass it through
 * R3F's async gl factory, never construct it synchronously.
 */
export async function makeWebGPURenderer(
  context: RNCanvasContext,
  canvas: CanvasShim,
  { antialias = true }: RendererOptions = {},
): Promise<THREE.WebGPURenderer> {
  const renderer = new THREE.WebGPURenderer({
    antialias,
    // Keep the renderer's final working surface in half-float. On WebGPU,
    // three asks the canvas context for rgba16float when this is set; H1's
    // macOS Release spike proves whether a native surface accepts that format.
    outputType: THREE.HalfFloatType,
    canvas: canvas as unknown as HTMLCanvasElement,
    context,
  });
  await renderer.init();
  setLastRenderer(renderer);

  const renderFrame = renderer.render.bind(renderer);
  renderer.render = ((scene: THREE.Scene, camera: THREE.Camera) => {
    const result = renderFrame(scene, camera);
    // Present only the frame that lands on the swapchain. Post-processing
    // renders the scene into an offscreen target through this same public
    // render() (PassNode), then composites to screen via a fullscreen quad;
    // presenting after the offscreen pass would flush a blank surface. The
    // final composite (and every non-post render) targets null → present then.
    if (renderer.getRenderTarget() === null) context.present();
    return result;
  }) as typeof renderer.render;

  return renderer;
}
