import "./polyfills";

import { useMemo } from "react";
import { useLoader } from "@react-three/fiber";
import { ImageBitmapLoader, Texture } from "three/webgpu";

import { resolveAsset, type AssetSource } from "./loaders";

/**
 * Suspense-load a standalone image as a three Texture, cross-platform.
 *
 *   const normals = useTexture(require("../assets/waternormals.jpg"), (t) => {
 *     t.wrapS = t.wrapT = THREE.RepeatWrapping;
 *   });
 *
 * Goes through ImageBitmapLoader on every platform: on web that's the
 * standard fetch + createImageBitmap path, on native our polyfill feeds the
 * encoded bytes to react-native-webgpu's native decoder — no DOM Image
 * either way, and three's WebGPU backend uploads ImageBitmaps directly.
 * `configure` runs before first use (same memo as texture creation), so
 * wrap/colorSpace/repeat settings apply to the initial upload.
 */
export function useTexture(
  source: AssetSource,
  configure?: (texture: Texture) => void,
): Texture {
  const bitmap = useLoader(
    ImageBitmapLoader as never,
    resolveAsset(source),
  ) as unknown as ImageBitmap;

  return useMemo(() => {
    const texture = new Texture(bitmap as never);
    // ImageBitmaps are decoded right-side-up; three's default flipY is for
    // DOM images and would double-flip on upload.
    texture.flipY = false;
    configure?.(texture);
    texture.needsUpdate = true;
    return texture;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bitmap]);
}
