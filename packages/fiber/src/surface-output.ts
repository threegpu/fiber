import * as THREE from "three/webgpu";

/**
 * Native swapchain precision for makeWebGPURenderer. Three asks the canvas
 * context for rgba16float, and Android's Vulkan surface shows its values as
 * sRGB display values. iOS differs: see surface-output.ios.ts.
 */
export const surfaceOutputType: THREE.TextureDataType = THREE.HalfFloatType;
