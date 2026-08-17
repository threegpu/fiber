import "./polyfills";

import { useLayoutEffect } from "react";
import { useLoader, useThree } from "@react-three/fiber";
// RGBELoader was renamed HDRLoader in r185 (RGBELoader now just warns and
// extends it). Both parse Radiance .hdr; HDRLoader avoids the deprecation log.
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";
import { PMREMGenerator, type DataTexture } from "three/webgpu";
import { pmremTexture } from "three/tsl";

import { resolveAsset, type AssetSource } from "./loaders";

/**
 * Suspense-load a Radiance .hdr equirectangular map as a DataTexture. Rides
 * the FileLoader fix in polyfills.ts (HDRLoader fetches with
 * responseType "arraybuffer", the exact path we patched). This is the raw
 * equirect; <Environment> runs it through PMREM for image-based lighting.
 */
export function useEnvironment(source: AssetSource): DataTexture {
  return useLoader(HDRLoader, resolveAsset(source)) as unknown as DataTexture;
}

/** Props for the `<Environment>` component. */
export interface EnvironmentProps {
  /** Metro asset (require("./studio.hdr")) or URL of a Radiance .hdr map. */
  files: AssetSource;
  /** Also paint the HDR as the scene background (equirect skybox). */
  background?: boolean;
}

/**
 * Image-based lighting for a Canvas scene, drei-`<Environment>`-shaped so the
 * eventual drei-on-native swap is a drop-in.
 *
 *   <Environment files={require("../assets/studio.hdr")} background />
 *
 * Loads the HDR, convolves it with PMREMGenerator on the WebGPU renderer, and
 * assigns the result to scene.environment (restored on unmount). PMREM's
 * fromEquirectangular is synchronous and only needs an initialized renderer,
 * which our async gl factory guarantees before any child renders.
 */
export function Environment({ files, background = false }: EnvironmentProps) {
  const texture = useEnvironment(files);
  const gl = useThree((state) => state.gl);
  const scene = useThree((state) => state.scene);

  useLayoutEffect(() => {
    const pmrem = new PMREMGenerator(gl as never);
    const target = pmrem.fromEquirectangular(texture);
    pmrem.dispose();

    const prevEnvironment = scene.environment;
    const prevBackgroundNode = scene.backgroundNode ?? null;
    scene.environment = target.texture;
    // WebGPU's Background renders only null | Color | Node; a raw equirect
    // Texture hits its "Unsupported background configuration" branch and
    // nothing draws. Sample our PMREM (already CubeUV-mapped, so pmremTexture
    // reuses it directly) through a backgroundNode to paint the HDR skybox.
    if (background) {
      scene.backgroundNode = pmremTexture(target.texture);
    }

    return () => {
      scene.environment = prevEnvironment;
      if (background) scene.backgroundNode = prevBackgroundNode;
      target.dispose();
    };
  }, [texture, gl, scene, background]);

  return null;
}
