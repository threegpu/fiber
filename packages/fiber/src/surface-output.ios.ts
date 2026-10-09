import * as THREE from "three/webgpu";

/**
 * iOS swapchain precision for makeWebGPURenderer: 8-bit (three asks for
 * bgra8unorm). Dawn's Metal surface ignores SurfaceColorManagement, so an
 * rgba16float CAMetalLayer keeps a nil colorspace and Core Animation reads it
 * as linear light. Three has already written sRGB display values, so each
 * one was encoded a second time: steelblue (70,130,180) showed as
 * (143,189,219). A bgra8unorm layer shows values as written, like web.
 */
export const surfaceOutputType: THREE.TextureDataType = THREE.UnsignedByteType;
